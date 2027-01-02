// test/client/escape-priority-test.ts — browser input lifetime, Escape/E arbitration, and limp/seat thresholds.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/escape-priority-test.ts
import { strict as assert } from 'node:assert';
import { mock } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { until } from '../gate/wait.ts';
import * as THREE from '../../client/node_modules/three/build/three.module.js';
GlobalRegistrator.register({ url: 'https://renderer.example/' });
globalThis.fetch = (async () => new Response('')) as any;

const base = `${import.meta.dir}/../../client/lib/`;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
const canvas = document.createElement('canvas');
document.body.append(canvas);
let focused = true, overlay = false, denied = false;
Object.defineProperty(document, 'hasFocus', { value: () => focused });
const pad = { index: 0, id: 'Xbox', connected: true, mapping: 'standard', axes: [0, 0, 0, 0],
  buttons: Array.from({ length: 17 }, () => ({ pressed: false })) };
Object.defineProperty(navigator, 'getGamepads', { value: () => {
  if (denied) throw new DOMException('denied', 'SecurityError');
  return [null, pad];
} });

const hints: string[] = [];
let ambient: string | null = null;
const uses: string[] = [];
const seatCalls: any[] = [];
const lamp = new THREE.Group();
const entities = new Map<string, any>([['lamp', lamp]]);
const things = new Map<string, any>();
const avatarMounts = new Map<string, any>();
const fell: { lean: number[] | null; v: number[] }[] = [];
let ladder = false, seated = false, seatLeaveBy = 'any', seatMove = 'none';
const me = {
  root: new THREE.Object3D(), pitch: 0, vrm: { scene: { visible: true } },
  setLimp() {}, setClip() {}, setPose() {}, clearPose() {}, ensureClip() {},
  headWorldPosition: () => null, restBonePositions: () => new Map(),
};

const REAL = new Set(['avatar/locomotion-clip.js', 'edit/selection.js', 'base.js', 'player/device-label.js', 'player/input.js', 'player/controller.js', 'player/mouse-cam.js', 'player/eye-ease.js', 'player/local-body.js', 'edit/build.js', 'ui/use-prompt.js', 'ui/markup.js', 'ui/windows.js', 'edit/multi-move.js', 'edit/dropdown.js']);
const overrides: Record<string, Record<string, unknown>> = {
  'core.js': { THREE, scene, camera, canvas, renderer: null },
  'ui/ui.js': {
    isOverlayOpen: () => overlay,
    flashHint: (h: string) => { hints.push(String(h)); },
    setAmbientHint: (h: unknown) => { ambient = h == null ? null : String(h); },
    toast() {},
    html: (s: TemplateStringsArray, ...v: unknown[]) => String.raw({ raw: s }, ...v),
  },
  'player/climb.js': { climbing: () => false, startClimb: () => ladder, cancelClimb() {} },
  'colliders.js': { resolveColliders: () => 0, lastBlockedTop: () => null, findSeat: () => null, raySegment: () => null },
  'world.js': {
    entities, avatarMounts, bags: () => things, componentMapOf: (id: string) => things.get(id) ?? null, drawnBagOf: (id: string) => things.get(id) ?? null,
    comps: new Map(), entityMeta: new Map(), editHolds: new Set(), objectOfId: (id: string) => id,
    mountTransform: (_id: string, out: any) => (seated ? (out.set(0, 0.5, 0), { yaw: 0, pose: 'sit' }) : null),
    seatSocket: () => ({ host: null, station: { action: 'sit', leaveBy: seatLeaveBy, input: { move: seatMove } } }),
    setBodySeat: (name: string, to: any) => { seatCalls.push([name, to]); if (to) avatarMounts.set(name, to); else avatarMounts.delete(name); },
    socketsOn: () => [], parentIdOf: () => null, socketWorldPos: () => null,
  },
  'avatar/occupy-body.js': {
    driveOccupied: () => ({ pos: new THREE.Vector3(), yaw: 0, clip: 'sitchair', q: new THREE.Quaternion(), sw: { socketQ: [0, 0, 0, 1] }, stage: 'seated', eval: { clips: [['sitchair', 1]] } }),
    releaseOccupied() {},
  },
  'player/my-body.js': { getMe: () => me, myBodyPrefs: () => ({ scale: 1 }) },
  'player/consent.js': { posable: () => true, pushable: () => true, bodyTable: () => ({}), onConsentChange() {}, noteHeld() {}, forget() {}, landed() {}, useWorld() {}, takeNotice: () => null },
  'player/consent-sync.js': { makeConsentSync: () => ({}) },
  'player/body-act.js': { bodyActAsPuppet() {}, refusedNotice() {} },
  'player/reach-net.js': { clearMyReach() {}, reachAnswered() { return null; } },
  'player/remotes.js': { serverNow: () => 0 },
  'ragdoll/body-sim.js': { makeRagdoll: (_me: any, lean: any) => ({ step: () => null, dispose() {}, setPin() {}, impulse() {}, carry(v: any) { fell.push({ lean: lean && lean.toArray(), v: v.toArray() }); }, done: false }) },
  'ragdoll/ragdoll.js': { jointPositions: () => new Map() },
  'ragdoll/body-drag.js': { initBodyDrag() {}, beingDragged: () => false, revokeDragged() {} },
  'get-up.js': { floorUnderLyingBody: () => 0, standingYWithoutAvatar: () => 0 },
  'edit/my-view.js': { outOfMyView: () => false },
  'edit/select-mask.js': { clickable: () => true },
  'xr/xr-ask.js': { xrActive: () => false },
  'ui/entity-names.js': { nameOf: (id: string) => id, plain: (w: string) => w, called: (id: string) => id, typeable: (w: string) => w },
  'net.js': { net: { myId: 'me' }, identities: new Map(), sendRequest: async () => ({ ok: true }), sendAnim() {} },
  'hand-actions.js': {
    requestWithBody: async (verb: string, args: any) => { if (verb === 'use') uses.push(`${args.id}:${args.action}`); return { ok: true }; },
    handsHint: () => null,
    physicsApi: { mine: () => [] },
  },
  'ui/actions.js': { register() {} },
  'edit/writes.js': { startOf: () => ({ c: {}, sent: [] }), revertPose() {}, hold: () => 1, holds: () => false, putBack() {}, sendOps() {}, hasBuildRights: () => true, rightsKnown: () => true },
  'edit/select-outline.js': { syncSelectOutline: () => new Map(), clearSelectOutline() {} },
  'edit/inspect.js': { foldRecord: (id: string) => (entities.has(id) ? {} : null) },
};
const wanted = new Map<string, Set<string>>();
const libKey = (file: string, spec: string) => { const k = path.relative(base, path.resolve(base, path.dirname(file), spec)).split(path.sep).join('/'); return k.startsWith('..') ? null : k; };
for (const file of ['player/controller.js', 'player/eye-ease.js', 'player/local-body.js', 'edit/build.js', 'edit/multi-move.js', 'ui/use-prompt.js', 'player/input.js', 'edit/dropdown.js']) {
  const src = readFileSync(base + file, 'utf8');
  for (const m of src.matchAll(/import\s+(?:([\w$]+)\s*,?\s*)?(?:\{([^}]*)\}|\*\s+as\s+([\w$]+))?\s*from\s*'(\.\.?\/[\w./-]+\.js)'/g)) {
    const key = libKey(file, m[4]); if (!key) continue;
    const names = wanted.get(key) ?? new Set<string>();
    for (const part of (m[2] ?? '').split(',')) { const n = part.trim().split(/\s+as\s+/)[0]; if (n) names.add(n); }
    if (m[1]) names.add('default');
    wanted.set(key, names);
  }
  for (const m of src.matchAll(/^import\s*'(\.\.?\/[\w./-]+\.js)'/gm)) { const key = libKey(file, m[1]); if (key && !wanted.has(key)) wanted.set(key, new Set()); }
}
for (const [file, names] of wanted) {
  if (REAL.has(file)) continue;
  const exports: Record<string, unknown> = {};
  for (const n of names) exports[n] = () => undefined;
  Object.assign(exports, overrides[file] ?? {});
  mock.module(base + file, () => exports);
}

const { CONFIG, bus } = await import('../../client/lib/base.js');
CONFIG.name = 'me';
const input = await import('../../client/lib/player/input.js');
const { myState, setPosture, getPosture, togglePhotoMode, swimHintText } = await import('../../client/lib/player/controller.js');
const photo = async () => (await import('../../client/lib/player/controller.js')).photoMode;
const { goLimp, isDowned, updateGetUp, updateMountedMe, dismountMe, updateSeatHint } = await import('../../client/lib/player/local-body.js');
const { setBuildMode, isBuilding, select, hasSelection, setEscapeHook } = await import('../../client/lib/edit/build.js');
const { initUsePrompt } = await import('../../client/lib/ui/use-prompt.js');
initUsePrompt({ myPos: () => myState.pos, camera, editing: () => isBuilding(), busy: () => false });

const actions: string[] = [];
bus.on('input-action', (a: string) => actions.push(a));
let stands = 0;
bus.on('cancel-stand', () => { stands++; });
const escape = () => {
  const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'Escape', key: 'Escape' });
  window.dispatchEvent(e);
  return e;
};
const sitOnABench = () => { setPosture('sit'); myState.seat = 'bench'; };

// ---- 1. Escape priority chain & pad bypass ---------------------------------

sitOnABench();
setBuildMode(true, { quiet: true });
select('lamp');
assert.equal(hasSelection(), true, 'fixture: something is selected');

let e = escape();
assert.equal(hasSelection(), false, 'the editor still gets the press');
assert.equal(e.defaultPrevented, true, 'a consumed press is a declined default');
assert.deepEqual(actions, [], 'deselecting must not ALSO stand you up');
assert.equal(myState.seat, 'bench');
assert.equal(getPosture(), 'sit');

e = escape();
assert.equal(isBuilding(), false, 'the next press leaves build mode');
assert.equal(e.defaultPrevented, true);
assert.deepEqual(actions, []);
assert.equal(myState.seat, 'bench', 'leaving build mode is not leaving the seat');

e = escape();
assert.equal(e.defaultPrevented, false, 'an unclaimed press is not declined');
assert.deepEqual(actions, ['cancel'], 'Escape with nothing selected still cancels');
assert.equal(myState.seat, null);
assert.equal(getPosture(), null);

// Pad B / ○ bypasses the editor chain
actions.length = 0;
sitOnABench();
setBuildMode(true, { quiet: true });
select('lamp');
bus.emit('input-action', 'cancel');
assert.deepEqual(actions, ['cancel']);
assert.equal(myState.seat, null, 'B / ○ stands you up even mid-build');
assert.equal(getPosture(), null);
assert.equal(hasSelection(), true, 'and it leaves the editor alone');
setBuildMode(false, { quiet: true });

// Cancel chain: photo mode goes before the seat
escape();
assert.equal(hasSelection(), false, 'fixture: nothing selected');
for (const press of [() => { escape(); }, () => bus.emit('input-action', 'cancel')]) {
  stands = 0; sitOnABench();
  togglePhotoMode();
  assert.equal(await photo(), true, 'fixture: photo mode on, seated');
  press();
  assert.equal(await photo(), false, 'the first press leaves photo mode');
  assert.equal(myState.seat, 'bench', 'and only that: still seated');
  assert.equal(getPosture(), 'sit');
  assert.equal(stands, 0, 'no mounted-seat dismount either');
  press();
  assert.equal(myState.seat, null, 'the second press stands you up');
  assert.equal(stands, 1);
}

// Escape closing a menu/overlay suppresses standing-state dismiss and cancel, but yields to live gestures. The closer's
// contract (#481): it declines default on the press it consumes, on document, so the window's fallback sees it.
const menu = document.createElement('div');
menu.className = 'dd-pop';
document.addEventListener('keydown', (k) => { if (k.code === 'Escape' && menu.isConnected) { k.preventDefault(); menu.remove(); } });
const escapeAtBody = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'Escape', key: 'Escape' }));
{ // an overlay (a dropdown is the real closer below)
  actions.length = 0; stands = 0; sitOnABench();
  menu.className = 'scrim open'; document.body.append(menu);
  escapeAtBody();
  assert.equal(menu.isConnected, false, 'fixture: the press closed an overlay');
  assert.deepEqual(actions, [], 'closing an overlay is not also a cancel');
  assert.equal(myState.seat, 'bench', 'closing an overlay leaves you seated');
  assert.equal(stands, 0);
}
{ // and a real closer keeps that contract: the skinned dropdown's list
  const { skinSelect } = await import('../../client/lib/edit/dropdown.js');
  const sel = document.createElement('select'); sel.innerHTML = '<option>a</option><option>b</option>'; document.body.append(sel); skinSelect(sel);
  actions.length = 0; stands = 0; sitOnABench();
  (sel.nextElementSibling as HTMLElement).click();
  assert.ok(document.querySelector('.dd-pop'), 'fixture: the dropdown list is open');
  (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'Escape', key: 'Escape' }));
  assert.equal(document.querySelector('.dd-pop'), null, 'Escape closes the dropdown list');
  assert.deepEqual(actions, [], 'and is not also a cancel');
  assert.equal(myState.seat, 'bench', 'so you stay seated');
  sel.nextElementSibling?.remove(); sel.remove();
}
sitOnABench(); setBuildMode(true, { quiet: true }); select('lamp');
menu.className = 'dd-pop'; document.body.append(menu);
escapeAtBody();
assert.equal(hasSelection(), true, 'closing a menu while building does not also deselect');

let gesture = true, cancelled = 0;
setEscapeHook(() => { if (!gesture) return false; gesture = false; cancelled++; return true; });
actions.length = 0;
menu.className = 'dd-pop'; document.body.append(menu);
escapeAtBody();
assert.equal(cancelled, 1, 'an Esc that closes a menu still cancels the drag in flight');
assert.equal(hasSelection(), true, 'and still leaves the selection');
assert.deepEqual(actions, [], 'and is no cancel');
setBuildMode(false, { quiet: true });
myState.seat = null; setPosture(null);

// Each consuming rung declines default; auto-repeat does nothing
const seatedStill = (what: string, ev: KeyboardEvent) => {
  assert.equal(ev.defaultPrevented, true, `${what} is a declined default`);
  assert.deepEqual(actions, [], `${what} is not also a cancel`);
  assert.equal(myState.seat, 'bench', `${what} leaves you seated`);
  assert.equal(stands, 0);
};
actions.length = 0; stands = 0; sitOnABench();
gesture = true; cancelled = 0;
seatedStill('cancelling a hooked gesture', escape());
assert.equal(cancelled, 1, 'fixture: the hook took the press');

const crate = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
crate.userData.entityId = 'crate'; crate.position.set(0, 0, -5); scene.add(crate); crate.updateMatrixWorld(true);
camera.position.set(0, 0, 0); camera.lookAt(0, 0, -1); camera.updateMatrixWorld(true);
entities.set('crate', crate);
setBuildMode(true, { quiet: true });
const cx = innerWidth / 2, cy = innerHeight / 2;
canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: cx, clientY: cy }));
window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: cx + 20, clientY: cy }));
{ const d = (globalThis as any).__buildDrag?.(); assert.deepEqual(d && { id: d.id, armed: d.armed, tool: d.tool }, { id: 'crate', armed: true, tool: 'move' }, 'fixture: a drag is armed'); }
actions.length = 0; stands = 0;
seatedStill('cancelling an armed drag', escape());
assert.equal((globalThis as any).__buildDrag?.(), null, 'the press cancelled the drag');
assert.equal(hasSelection(), true, 'and only the drag: the selection stays');

const repeat = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'Escape', key: 'Escape', repeat: true });
window.dispatchEvent(repeat);
assert.equal(hasSelection(), true, 'an auto-repeat does not deselect');
assert.equal(isBuilding(), true, 'nor leave build mode');
assert.deepEqual(actions, [], 'nor cancel');
window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
setBuildMode(false, { quiet: true });
entities.delete('crate'); scene.remove(crate);
myState.seat = null; setPosture(null);

// ---- 2. Pad legend shown once & E / X arbitration --------------------------

const legends = () => hints.filter(h => h.startsWith('controller —')).length;
assert.equal(legends(), 0, 'fixture: no pad has spoken yet');
input.noteInput('gamepad');
assert.equal(legends(), 1, 'the first pad frame teaches the legend');
input.noteInput('keyboard'); input.noteInput('gamepad');
input.noteInput('keyboard'); input.noteInput('gamepad');
assert.equal(legends(), 1, 'reaching for the mouse and back does not re-teach it');

things.set('lamp', { reactions: { toggle: { kind: 'toggle' } } });
myState.pos.set(0, 0, 0);
const pressE = () => {
  window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'KeyE', key: 'e' }));
  window.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, code: 'KeyE', key: 'e' }));
};
const used = (n: number) => until(`${n} use(s)`, () => uses.length >= n || null, { ms: 2000 });
ladder = true; pressE();
ladder = false; pressE(); await used(1);
assert.deepEqual(uses, ['lamp:toggle'], 'E at a ladder climbs and does not also use; E with no ladder is the contextual use');

uses.length = 0;
bus.emit('input-action', 'use'); await used(1);
assert.deepEqual(uses, ['lamp:toggle'], 'the pad\'s use button uses what E would');
setBuildMode(true, { quiet: true });
bus.emit('input-action', 'use');
setBuildMode(false, { quiet: true });
bus.emit('input-action', 'use'); await used(2);
assert.deepEqual(uses, ['lamp:toggle', 'lamp:toggle'], 'and, like E, does nothing while building');

// ---- 3. Browser input lifetime, focus suppression & fallback (from input-dom)

actions.length = 0;
input.noteInput('keyboard');
input.pollInput(); pad.buttons[2].pressed = true;
input.pollInput(); input.pollInput(); assert.deepEqual(actions, ['use']);
assert.equal(input.usePrompt(), 'X / □');
assert.equal(input.cancelPrompt(), 'B / ○');
input.keys.add('KeyW'); input.touchState.moveX = 1;
focused = false; window.dispatchEvent(new Event('blur')); input.pollInput();
assert.equal(input.readActions().moveX, 0); assert.equal(input.readActions().moveZ, 0);
focused = true; input.pollInput(); assert.equal(actions.length, 1);
pad.buttons[2].pressed = false; input.pollInput();
overlay = true; pad.buttons[2].pressed = true; input.pollInput();
overlay = false; input.pollInput(); assert.equal(actions.length, 1);
pad.buttons[2].pressed = false; input.pollInput();

const editor = document.createElement('div'); editor.contentEditable = 'true'; editor.tabIndex = 0;
document.body.append(editor); editor.focus();
pad.axes[0] = 1; input.pollInput(); assert.equal(input.readActions().moveX, 0);
editor.blur(); pad.axes[0] = 0; input.pollInput();
pad.axes[0] = 1; input.pollInput(); assert.equal(input.readActions().moveX, 1);

editor.setAttribute('contenteditable', '');
let clears = 0; bus.on('input-clear', () => { clears++; });
editor.focus();
assert.equal(input.typing(), true, 'bare contenteditable is someone typing');
for (let i = 0; i < 5; i++) input.pollInput();
assert.equal(input.readActions().moveX, 0);
assert.equal(clears, 1, 'a blocked frame clears once, not every frame');
editor.blur(); editor.remove();
pad.axes[0] = 0; input.pollInput(); pad.axes[0] = 1; input.pollInput();
assert.equal(input.readActions().moveX, 1);

pad.connected = false; window.dispatchEvent(new Event('gamepaddisconnected'));
input.pollInput(); assert.equal(input.readActions().moveX, 0);
denied = true; input.keys.add('KeyW'); input.pollInput();
assert.equal(input.readActions().moveZ, -1, 'denied API retains keyboard');
bus.emit('net', { joined: false }); assert.equal(input.keys.size, 0);
input.keys.add('KeyW'); input.touchState.moveX = 1;
document.dispatchEvent(new Event('visibilitychange'));
assert.equal(input.keys.size, 0); assert.equal(input.touchState.moveX, 0);
input.keys.add('Space'); window.dispatchEvent(new Event('pagehide'));
assert.equal(input.readActions().jump, false);
input.setInputAvailable(() => false); input.requestAction('use'); assert.equal(actions.length, 1);
input.setInputAvailable(() => true); denied = false; pad.connected = true; pad.axes.fill(0); input.pollInput();

// ---- 4. Limp get-up neutral latch, seat thresholds & device-aware hint -----

const neutralPad = () => { input.keys.clear(); input.touchState.moveX = input.touchState.moveZ = 0; pad.axes.fill(0); pad.buttons.forEach(b => { b.pressed = false; }); input.pollInput(); };
neutralPad();
input.keys.add('KeyW');
goLimp();
assert.equal(isDowned(), true);
for (let i = 0; i < 90; i++) updateGetUp();
assert.equal(isDowned(), true, 'a key held through the shove must not stand you back up');
neutralPad(); updateGetUp();
assert.equal(isDowned(), true, 'the neutral frame re-arms, it does not stand you up');
input.keys.add('KeyW'); updateGetUp();
assert.equal(isDowned(), false, 'movement that starts after the fall does stand you up');

neutralPad(); goLimp(); input.keys.add('Space');
for (let i = 0; i < 5; i++) updateGetUp();
assert.equal(isDowned(), true, 'a held jump at the moment of the shove is not a new press');
neutralPad(); updateGetUp(); input.keys.add('Space'); updateGetUp();
assert.equal(isDowned(), false);

// Sub-threshold stick drift (~0.01) leaves body down and seated
neutralPad(); goLimp(); updateGetUp();
pad.axes[1] = -0.19; input.pollInput();
for (let i = 0; i < 90; i++) updateGetUp();
assert.equal(isDowned(), true, 'sub-threshold stick drift leaves a body down');
pad.axes[1] = -0.6; input.pollInput(); updateGetUp();
assert.equal(isDowned(), false);
neutralPad();

seated = true; seatLeaveBy = 'any'; seatCalls.length = 0;
avatarMounts.set('me', { to: 'swing' });
pad.axes[0] = 0.19; input.pollInput();
updateMountedMe(0.016);
assert.equal(seatCalls.length, 0, 'sub-threshold stick drift keeps you seated');
pad.axes[0] = 0.6; input.pollInput();
updateMountedMe(0.016);
assert.deepEqual(seatCalls[0], ['me', null], 'real movement gets you off the seat');

seatCalls.length = 0; neutralPad(); avatarMounts.set('me', { to: 'swing' });
pad.buttons[0].pressed = true; input.pollInput();
updateMountedMe(0.016);
assert.deepEqual(seatCalls[0], ['me', null], 'jump (A / Space) gets you off the seat');

seatCalls.length = 0; neutralPad(); avatarMounts.set('me', { to: 'swing' });
bus.emit('cancel-stand');
assert.deepEqual(seatCalls[0], ['me', null], 'cancel-stand (B / ○ / Escape) gets you off the seat');

// Script-only seat refusal hint follows the active input device
seatLeaveBy = 'script';
hints.length = 0; avatarMounts.set('me', { to: 'throne' });
input.noteInput('gamepad');
assert.equal(dismountMe('menu'), false);
assert.match(hints.at(-1) ?? '', /B \/ ○/, 'gamepad refusal hint names B / ○, not X');
avatarMounts.delete('me');
// wait past no repeat arming by leaving and re-mounting via a non-menu kind (keyboard path)
input.noteInput('keyboard');
avatarMounts.set('me', { to: 'throne' });
hints.length = 0;
assert.equal(dismountMe('move'), false);
assert.match(hints.at(-1) ?? '', /<kbd>X<\/kbd> again \(or hold it\)/, 'keyboard refusal hint names X again or hold');

// #481: the seat reads actions. Held leave (keyboard X, pad B / ○) gets you off a seat that holds you; a seat that steers
// reads the per-axis stick (W+D is full throttle and full steer, as the held keys were)
const { ESCAPE_HOLD_S } = await import('../../shared/socket-body.js');
for (const [what, hold] of [['X', () => input.keys.add('KeyX')], ['B / ○', () => { pad.buttons[1].pressed = true; }]] as const) {
  neutralPad(); seatCalls.length = 0; avatarMounts.set('me', { to: 'throne' });
  hold(); input.pollInput();
  for (let t = 0; t <= ESCAPE_HOLD_S + 0.1 && !seatCalls.length; t += 0.1) { input.pollInput(); updateMountedMe(0.1); }
  assert.deepEqual(seatCalls.at(-1), ['me', null], `holding ${what} gets you off a seat that lets you go only when the world does`);
}
// #503 review: a stick or A held as the last XR session ended is not this session's first frame (the drive runs before updateXR)
neutralPad(); seatLeaveBy = 'any'; seatCalls.length = 0; avatarMounts.set('me', { to: 'swing' });
input.setXrSession(true); Object.assign(input.xrIntent, { fwd: 0.9, strafe: 0.5, jump: true, pitchDown: 1 }); input.setXrSession(false);
input.setXrSession(true); updateMountedMe(0.016);
assert.deepEqual(seatCalls, [], 'entering a headset session again keeps you seated');
input.setXrSession(false); avatarMounts.delete('me');
neutralPad(); seatLeaveBy = 'any'; seatMove = 'drive'; avatarMounts.set('me', { to: 'cart' });
input.keys.add('KeyW'); input.keys.add('KeyD'); updateMountedMe(0.016);
assert.deepEqual([avatarMounts.get('me')?.in?.throttle, avatarMounts.get('me')?.in?.steer], [1, 1], 'W+D drives a seat that steers at full throttle and full steer');
neutralPad(); seatMove = 'none'; avatarMounts.delete('me');

// #481: the seat and swim hints name the device in use, from the same tables as every other hint
{ const seatHint = (kind: string, move: string) => { input.noteInput(kind); seatMove = move; avatarMounts.set('me', { to: 'swing' }); updateSeatHint(1); avatarMounts.delete('me'); return ambient ?? ''; };
  seatLeaveBy = 'any';
  assert.equal(seatHint('keyboard', 'none'), '<kbd>X</kbd> get up · <kbd>WASD</kbd> hop off', 'keyboard: the seat hint as it was');
  assert.equal(seatHint('keyboard', 'drive'), '<kbd>X</kbd> get up · <kbd>WASD</kbd> drive');
  assert.equal(seatHint('gamepad', 'none'), '<kbd>B / ○</kbd> get up · <kbd>left stick</kbd> hop off', 'pad: B / ○ and the left stick, not X and WASD');
  assert.equal(seatHint('gamepad', 'drive'), '<kbd>B / ○</kbd> get up · <kbd>left stick</kbd> drive');
  assert.match(seatHint('touch', 'drive'), /<kbd>stick<\/kbd> drive/, 'touch: the stick');
  input.noteInput('keyboard');
  assert.equal(swimHintText(), 'swimming — WASD where you look (look down to dive), Space rise, C / Ctrl sink, Shift faster', 'keyboard: the swim hint as it was');
  input.noteInput('gamepad');
  assert.equal(swimHintText(), 'swimming — left stick where you look (look down to dive), A / × rise, left stick click faster', 'pad: its own buttons, and no dive it does not have');
  input.noteInput('touch');
  assert.equal(swimHintText(), 'swimming — stick where you look (look down to dive), ⤒ rise, ⤓ sink', 'touch: the stick and the ⤒ ⤓ buttons');
  assert.equal(input.deviceLabel('voice:mic', 'the mic button'), 'the mic button', 'touch: unbound action returns click/tap affordance, not a desktop key');
  assert.equal(input.cancelPrompt(), 'Stand', 'touch: cancelPrompt returns Stand affordance, not X');
  input.setXrSession(true);
  assert.equal(input.deviceLabel('voice:mic', 'the mic button'), 'left X', 'vr: bound XR action returns XR controller button');
  assert.equal(input.deviceLabel('panel:edit', 'the build button'), 'the build button', 'vr: unbound action returns affordance fallback');
  assert.equal(swimHintText(), 'swimming — left stick where you look (look down to dive), right A rise', 'vr: left stick and right A');
  input.setXrSession(false);
  input.noteInput('keyboard');
  assert.equal(input.deviceLabel('edit:undo', { mac: true }), '⌘Z', 'keyboard: respects mac option');
  seatMove = 'none'; ambient = null;
}

// ---- F1 hide entire HUD (incl. Build mode) & bare Escape restores it on top of its other functions ----
{
  const Win = await import('../../client/lib/ui/windows.js');
  const f1 = (repeat = false) => {
    const ev = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'F1', key: 'F1', repeat });
    window.dispatchEvent(ev);
    return ev;
  };
  // Pre-entry join screen blocks F1; once closed, F1 works in Play and Build mode (even with an input focused)
  const door = document.createElement('div'); door.id = 'join-screen'; door.className = 'scrim open';
  document.body.append(door);
  f1();
  assert.equal(Win.hudHidden(), false, 'F1 does not hide the HUD while the join door is open');
  door.classList.remove('open');

  setBuildMode(true, { quiet: true });
  select('lamp');
  const field = document.createElement('input');
  document.body.append(field);
  field.focus();
  const f1Ev = f1();
  assert.equal(f1Ev.defaultPrevented, true, 'F1 prevents browser help popup');
  assert.equal(Win.hudHidden(), true, 'F1 hides the HUD in Build mode even while an input is focused');
  assert.notEqual(document.activeElement, field, 'hiding the HUD blurs focused HUD controls');
  f1(true);
  assert.equal(Win.hudHidden(), true, 'held F1 repeat does not strobe the HUD back on');

  // Bare Escape restores the hidden HUD ON TOP OF its normal Build-mode function (deselecting lamp)
  const escBuild = escape();
  assert.equal(Win.hudHidden(), false, 'Esc brings the hidden HUD back in Build mode');
  assert.equal(hasSelection(), false, 'Esc still deselects on the same press');
  assert.equal(escBuild.defaultPrevented, true, 'build mode still consumes Escape as before');
  setBuildMode(false, { quiet: true });

  // Bare Escape in Play mode restores HUD AND still runs cancel (stands up)
  actions.length = 0; sitOnABench();
  f1();
  assert.equal(Win.hudHidden(), true, 'F1 hides the HUD in Play mode');
  escape();
  assert.equal(Win.hudHidden(), false, 'Esc brings the hidden HUD back in Play mode');
  assert.deepEqual(actions, ['cancel'], 'Esc still fires cancel alongside restoring the HUD');
  assert.equal(myState.seat, null, 'Esc still stands you up on the same press');

  // Browser-swallowed Escape on fullscreen exit restores the HUD; F11 programmatic exit keeps it hidden
  let fsEl: Element | null = document.documentElement;
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => fsEl });
  document.dispatchEvent(new Event('fullscreenchange'));
  f1();
  assert.equal(Win.hudHidden(), true);
  fsEl = null;
  document.dispatchEvent(new Event('fullscreenchange'));
  assert.equal(Win.hudHidden(), false, 'browser-swallowed Esc leaving fullscreen restores the HUD');
  fsEl = document.documentElement;
  document.dispatchEvent(new Event('fullscreenchange'));
  f1();
  Win.noteOwnFullscreenExit();
  fsEl = null;
  document.dispatchEvent(new Event('fullscreenchange'));
  assert.equal(Win.hudHidden(), true, 'programmatic F11 fullscreen exit leaves HUD hidden');
  Win.setHudHidden(false);

  // Browser-swallowed Escape on pointer-lock exit restores the HUD; M programmatic exit keeps it hidden
  let plEl: Element | null = canvas;
  Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => plEl });
  document.dispatchEvent(new Event('pointerlockchange'));
  f1();
  assert.equal(Win.hudHidden(), true);
  plEl = null;
  document.dispatchEvent(new Event('pointerlockchange'));
  assert.equal(Win.hudHidden(), false, 'browser-swallowed Esc leaving pointer lock restores the HUD');
  plEl = canvas;
  document.dispatchEvent(new Event('pointerlockchange'));
  f1();
  Win.noteOwnPointerLockExit();
  plEl = null;
  document.dispatchEvent(new Event('pointerlockchange'));
  assert.equal(Win.hudHidden(), true, 'programmatic M pointer-lock exit leaves HUD hidden');
  Win.setHudHidden(false);

  // CSS class-wide hiding rule in client/index.html hides every body-mounted HUD/voice/VR/build-mode element
  const htmlSrc = readFileSync(`${import.meta.dir}/../../client/index.html`, 'utf8');
  const rule = htmlSrc.match(/html:not\(\.lite\)\s+body\.photo\s*>\s*([^{]+)\{\s*display:\s*none\s*!important;\s*\}/);
  assert.ok(rule, 'client/index.html uses a class-wide body.photo > :not(...) rule instead of a fragile ID allowlist');
  const sel = `html:not(.lite) body.photo > ${rule![1].trim()}`;
  const mic = Object.assign(document.createElement('button'), { id: 'micbtn' });
  const ear = Object.assign(document.createElement('button'), { id: 'earbtn' });
  const xr = Object.assign(document.createElement('button'), { id: 'xrbtn' });
  const top = Object.assign(document.createElement('div'), { className: 'edit-top' });
  const vid = document.createElement('video');
  const veil = Object.assign(document.createElement('div'), { className: 'xr-veil' });
  document.body.append(mic, ear, xr, top, vid, veil);
  Win.setHudHidden(true);
  for (const [name, el] of [['#micbtn', mic], ['#earbtn', ear], ['#xrbtn', xr], ['.edit-top', top]] as const) {
    assert.equal(el.matches(sel), true, `body.photo CSS hides ${name}`);
  }
  for (const [name, el] of [['canvas', canvas], ['video', vid], ['#join-screen', door], ['.xr-veil', veil]] as const) {
    assert.equal(el.matches(sel), false, `body.photo CSS keeps ${name}`);
  }
  Win.setHudHidden(false);
  for (const el of [door, field, mic, ear, xr, top, vid, veil]) el.remove();
}

// ---- one velocity: going limp ---------------------------------------------
{
  const ctl = await import('../../client/lib/player/controller.js');
  if (isDowned()) { const { getUp } = await import('../../client/lib/player/local-body.js'); getUp(); }
  ctl.landMe(); fell.length = 0; goLimp();
  assert.ok(fell[0].lean && Math.abs(Math.hypot(...fell[0].lean) - 0.9) < 1e-9 && Math.hypot(...fell[0].v) === 0, 'limp standing still: the topple, and no speed of its own');
  (await import('../../client/lib/player/local-body.js')).getUp();
  ctl.setRightsHook(() => ({ fly: true })); ctl.armFlight(['L_Wing_Upper', 'R_Wing_Upper']);
  bus.emit('key', { code: 'KeyF' });
  assert.equal(ctl.flying(), true, 'fixture: F takes off');
  for (let i = 0; i < 40; i++) ctl.updateMe(1 / 60, me as any);
  const v = [...myState.v!]; assert.ok(Math.hypot(v[0], v[2]) > 3, 'fixture: the flight is under way');
  fell.length = 0; goLimp();
  assert.equal(ctl.flying(), false, 'going limp ends the flight, so getting up never takes it up again');
  assert.deepEqual(fell, [{ lean: null, v }], 'and the body goes down at the whole of the flight\'s velocity, with no topple of its own');

  // coming down faster along the ground than legs can run out
  const { getUp } = await import('../../client/lib/player/local-body.js');
  const land = (v: number, headset = false) => { getUp(); ctl.setXrProbe(() => headset); myState.pos.set(0, 0.05, 0); ctl.handBack({ v: [v, 0, 0] }); fell.length = 0;
    for (let i = 0; i < 10; i++) { if (!isDowned()) ctl.updateMe(1 / 60, me as any); } const went = isDowned(); ctl.setXrProbe(() => false); return [went, fell[0] ? Math.round(fell[0].v[0]) : null]; };
  assert.deepEqual([land(11.5), land(14), land(14, true)], [[false, null], [true, 14], [true, 14]], 'a landing at 14 m/s along the ground knocks a body over on desktop and in a headset alike, while 11.5 runs out');
  if (isDowned()) getUp();
}

console.log('Escape priority, input lifetime, limp/seat thresholds and E arbitration checks passed');
process.exit(0);
