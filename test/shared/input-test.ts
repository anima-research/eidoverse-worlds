import { strict as assert } from 'node:assert';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  createPadInput, stick, standardPad, actions, moving, neutralLatch, MOVE_MIN,
} from '../../shared/input.js';

const pad = { index: 0, id: 'Xbox', connected: true, mapping: 'standard',
  axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false })) };
assert.deepEqual(stick(0.1, -0.1), [0, 0]);
assert.deepEqual(stick(NaN, Infinity), [0, 0]);
assert(Math.abs(Math.hypot(...stick(1, 1)) - 1) < 1e-9);
assert(Math.abs(stick(0.59, 0)[0] - 0.5) < 1e-9);
assert.equal(standardPad({ ...pad, mapping: '' }).moveX, 0);
const input = createPadInput();
pad.buttons[2].pressed = true;
assert.equal(input.sample([null, pad]).edges.use, false, 'discovery must not activate held use');
pad.buttons[2].pressed = false; input.sample([pad]);
pad.buttons[2].pressed = true;
assert.equal(input.sample([pad]).edges.use, true);
for (let i = 0; i < 120; i++) assert.equal(input.sample([pad]).edges.use, false);
input.sample([pad], false);
assert.equal(input.sample([pad]).use, false, 'return from modal requires neutral');
pad.buttons[2].pressed = false; input.sample([pad]);
pad.axes = [1, -1, 0.5, -0.5];
let value = input.sample([pad]);
assert(value.moveX > 0 && value.moveZ < 0 && value.lookX > 0 && value.lookY < 0);
assert.equal(input.sample([]).moveX, 0);
assert.equal(input.sample([pad]).moveX, 0, 'reconnect requires neutral sticks');
pad.axes.fill(0); input.sample([pad]);
pad.buttons[0].pressed = true; pad.buttons[1].pressed = true;
value = input.sample([pad]); assert(value.edges.jump && value.edges.cancel);
input.clear(); assert.equal(input.sample([pad]).jump, false);
pad.buttons.forEach(b => b.pressed = false);
const neutral = standardPad(pad);
const keyboard = actions(new Set(['KeyW', 'KeyD', 'Space']), { moveX: 0, moveZ: 0 }, neutral);
assert(Math.abs(Math.hypot(keyboard.moveX, keyboard.moveZ) - 1) < 1e-9);
assert(keyboard.jump && keyboard.moveZ < 0);
assert.equal(actions(new Set(), { moveX: 0.5, moveZ: 0 }, neutral).moveX, 0.5);
assert.equal(actions(new Set(['KeyW']), { moveX: 0, moveZ: 0 }, { ...neutral, moveX: 0.05, moveZ: 0.05 }).moveZ, -1, 'a resting pad inside noise never overrides a held key');

const scratch: any = { moveX: 9, moveZ: 9, jump: true, run: true, creep: true };
assert.equal(actions(new Set(['KeyW']), { moveX: 0, moveZ: 0 }, neutral, undefined, scratch), scratch, 'out-parameter is returned');
assert.equal(scratch.moveZ, -1);
assert.equal(scratch.jump, false, 'every field is overwritten');
assert.equal(scratch.run, false); assert.equal(scratch.creep, false);
actions(new Set(['KeyS']), { moveX: 0, moveZ: 0 }, neutral, undefined, scratch);
assert.equal(scratch.moveZ, 1, 'scratch is overwritten, not merged');
const a = actions(new Set(), { moveX: 0, moveZ: 0 }, neutral);
const b = actions(new Set(), { moveX: 0, moveZ: 0 }, neutral);
assert.notEqual(a, b, 'omitting scratch returns a fresh object');
input.clear(); input.sample([pad]);
const second = { ...pad, index: 1, id: 'PlayStation', axes: [1, 0, 0, 0] };
assert.equal(input.sample([second, pad]).moveX, 0, 'retain selected pad despite list order');
assert.equal(input.sample([second]).moveX, 0, 'replacement must return to neutral');
second.axes[0] = 0; input.sample([second]);
second.axes[0] = 1; assert.equal(input.sample([second]).moveX, 1);

assert.equal(MOVE_MIN, 0.08);
const drift = stick(0.19, 0)[0];
assert(drift > 0 && drift < MOVE_MIN);
assert.equal(moving({ moveX: drift, moveZ: 0 }), false, 'stick drift is not walking');
assert.equal(moving({ moveX: 0, moveZ: -0.5 }), true);
assert.equal(moving(undefined as any), false);

const latch = neutralLatch();
for (let i = 0; i < 5; i++) assert.equal(latch.edge(true), false, 'input held through disarm is not a press');
assert.equal(latch.edge(false), false, 'neutral frame only re-arms');
assert.equal(latch.edge(true), true);
assert.equal(latch.edge(true), true);
latch.disarm();
assert.equal(latch.edge(true), false, 'second disarm needs another neutral frame');

// ---- #481: one action state. The keyboard map is the one every mode had before (same keys, same things) ----
const pressed = (code: string) => {
  const a: any = actions(new Set([code]));
  return Object.keys(a).filter(k => a[k] === true).sort().join(' ');
};
const OLD_KEYBOARD: Record<string, string> = {   // written out, not read from KEY_BINDS: changing a binding must be a decision
  Space: 'jump rise', ShiftLeft: 'camFast run', ShiftRight: 'run', AltLeft: 'camFine creep', AltRight: 'creep',
  KeyC: 'dive', ControlLeft: 'dive', ControlRight: 'dive', KeyX: 'leave rehearseDown', KeyR: 'rehearseRecover',
  KeyE: 'camUp', KeyQ: 'camDown', BracketLeft: 'zoomIn', BracketRight: 'zoomOut', KeyF: '', KeyZ: '',
};
for (const [code, want] of Object.entries(OLD_KEYBOARD)) assert.equal(pressed(code), want, `${code} is ${want || 'no held action'}`);
const wd: any = actions(new Set(['KeyW', 'KeyD']));
assert.deepEqual([wd.axisX, wd.axisZ], [1, -1], 'per-axis (helm, seat, flight, photo): W+D is full throttle AND full steer');
assert(Math.abs(wd.moveX - Math.SQRT1_2) < 1e-9 && Math.abs(wd.moveZ + Math.SQRT1_2) < 1e-9, 'the walk vector stays normalized');
assert.deepEqual([actions(new Set(['ArrowLeft'])).axisX, actions(new Set(['ArrowDown'])).axisZ], [-1, 1]);
const up: any = actions(new Set(), { moveX: 0, moveZ: 0, rise: true, dive: false });
assert(up.jump && up.rise && !up.dive, 'the touch ⤒ button is jump and rise, as Space is');
assert.equal((actions(new Set(), { moveX: 0, moveZ: 0, rise: false, dive: true }) as any).dive, true, 'the touch ⤓ button dives');
const padA: any = actions(new Set(), undefined, { ...neutral, jump: true });
assert(padA.jump && padA.rise, 'pad A rises in water, as it jumps on land');
assert.equal((actions(new Set(), undefined, { ...neutral, cancel: true }) as any).leave, true, 'pad B / ○ held is the held leave');
const xr = { active: true, fwd: 0.9, strafe: 0, jump: true };
const vr: any = actions(new Set(['KeyS']), undefined, neutral, xr);
assert(vr.moveZ < -0.8 && vr.axisZ < -0.8 && vr.jump && vr.rise, 'a headset stick overrides keys; its A jumps and rises');
const off: any = actions(new Set(), undefined, neutral, { ...xr, active: false });
assert(!off.jump && off.moveZ === 0, 'outside a session the XR state is ignored');

// ---- #481 guard: only the translator reads physical key codes for held state ----
const root = path.join(import.meta.dir, '../..');
const TRANSLATOR = new Set(['client/lib/player/input.js', 'shared/input.js']);
const RAW = [
  /\.has\(\s*['"](?:Key[A-Z]|Digit\d|Arrow(?:Up|Down|Left|Right)|Shift(?:Left|Right)|Control(?:Left|Right)|Alt(?:Left|Right)|Space|Bracket(?:Left|Right))['"]/,
  /\[\s*['"]Key[A-Z]['"]\s*,\s*['"]Arrow/,   // a held-key table (MOVE_KEYS-shaped: a letter and its arrow)
  /import\s*\{[^}]*\b(?:keys|xrIntent)\b[^}]*\}\s*from\s*['"][^'"]*\/controller\.js['"]/,
  /import\s*\{[^}]*\bkeys\b[^}]*\}\s*from\s*['"][^'"]*\/input\.js['"]/,
];
const offenders: string[] = [];
const walk = (dir: string) => {
  for (const n of readdirSync(path.join(root, dir))) {
    const rel = `${dir}/${n}`;
    if (n === 'node_modules') continue;
    if (statSync(path.join(root, rel)).isDirectory()) walk(rel);
    else if (rel.endsWith('.js') && !TRANSLATOR.has(rel)) {
      readFileSync(path.join(root, rel), 'utf8').split('\n').forEach((line, i) => {
        if (RAW.some(r => r.test(line))) offenders.push(`${rel}:${i + 1}: ${line.trim().slice(0, 120)}`);
      });
    }
  }
};
walk('client/lib'); walk('shared');
assert.deepEqual(offenders, [], 'gameplay reads actions (client/lib/player/input.js readActions), never held key codes');
assert.equal(/export const xrIntent/.test(readFileSync(path.join(root, 'client/lib/player/controller.js'), 'utf8')), false, 'xrIntent lives in the translator');

console.log('Input normalization and edge checks passed');
