import { strict as assert } from 'node:assert';
import {
  createPadInput, stick, standardPad, movement, moving, neutralLatch, MOVE_MIN,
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
const keyboard = movement(new Set(['KeyW', 'KeyD', 'Space']), { moveX: 0, moveZ: 0 }, neutral);
assert(Math.abs(Math.hypot(keyboard.moveX, keyboard.moveZ) - 1) < 1e-9);
assert(keyboard.jump && keyboard.moveZ < 0);
assert.equal(movement(new Set(), { moveX: 0.5, moveZ: 0 }, neutral).moveX, 0.5);
assert.equal(movement(new Set(['KeyW']), { moveX: 0, moveZ: 0 }, { ...neutral, moveX: 0.05, moveZ: 0.05 }).moveZ, -1, 'a resting pad inside noise never overrides a held key');

const scratch: any = { moveX: 9, moveZ: 9, jump: true, run: true, creep: true };
assert.equal(movement(new Set(['KeyW']), { moveX: 0, moveZ: 0 }, neutral, scratch), scratch, 'out-parameter is returned');
assert.equal(scratch.moveZ, -1);
assert.equal(scratch.jump, false, 'every field is overwritten');
assert.equal(scratch.run, false); assert.equal(scratch.creep, false);
movement(new Set(['KeyS']), { moveX: 0, moveZ: 0 }, neutral, scratch);
assert.equal(scratch.moveZ, 1, 'scratch is overwritten, not merged');
const a = movement(new Set(), { moveX: 0, moveZ: 0 }, neutral);
const b = movement(new Set(), { moveX: 0, moveZ: 0 }, neutral);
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

console.log('Input normalization and edge checks passed');
