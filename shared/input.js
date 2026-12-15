// Pure input normalization. Standard Gamepad mapping only; no synthetic keys.
export function stick(x = 0, y = 0, deadZone = 0.18) {
  x = Number.isFinite(x) ? Math.max(-1, Math.min(1, x)) : 0;
  y = Number.isFinite(y) ? Math.max(-1, Math.min(1, y)) : 0;
  const length = Math.hypot(x, y);
  if (length <= deadZone) return [0, 0];
  const scale = (Math.min(1, length) - deadZone) / (1 - deadZone) / length;
  return [x * scale, y * scale];
}

const empty = () => ({ moveX: 0, moveZ: 0, lookX: 0, lookY: 0,
  jump: false, use: false, cancel: false, run: false });

/** Shared movement threshold across walking, seat dismount and get-up. */
export const MOVE_MIN = 0.08;
export const moving = (input) =>
  Math.abs(input?.moveX ?? 0) > MOVE_MIN || Math.abs(input?.moveZ ?? 0) > MOVE_MIN;

/** Edge latch requiring a neutral frame after disarm() before returning true. */
export function neutralLatch() {
  let armed = false;
  return {
    disarm() { armed = false; },
    edge(active) { if (!armed) { armed = !active; return false; } return !!active; },
  };
}

export function standardPad(pad) {
  const result = empty();
  if (!pad?.connected || pad.mapping !== 'standard') return result;
  [result.moveX, result.moveZ] = stick(pad.axes?.[0], pad.axes?.[1]);
  [result.lookX, result.lookY] = stick(pad.axes?.[2], pad.axes?.[3]);
  const pressed = i => !!pad.buttons?.[i]?.pressed;
  result.jump = pressed(0); result.cancel = pressed(1); result.use = pressed(2);
  result.run = pressed(10);
  return result;
}

export function createPadInput() {
  let identity = null, armed = false, previous = empty();
  return {
    clear() { identity = null; armed = false; previous = empty(); },
    sample(pads, enabled = true) {
      const available = Array.from(pads ?? []).filter(p => p?.connected && p.mapping === 'standard');
      const id = p => `${p.index}:${p.id}`;
      const pad = available.find(p => id(p) === identity) ?? available[0];
      const nextIdentity = pad ? id(pad) : null;
      if (identity !== nextIdentity || !enabled) armed = false;
      identity = nextIdentity;
      const value = standardPad(pad);
      const active = Object.values(value).some(Boolean);
      if (enabled && pad && !active) armed = true;
      const result = enabled && armed ? value : empty();
      const edges = {};
      for (const action of ['jump', 'use', 'cancel']) edges[action] = result[action] && !previous[action];
      previous = result;
      return { ...result, edges, active: enabled && armed && active, connected: !!pad };
    },
  };
}

/** Keyboard bindings, one table (Godot's InputMap, Unity's action map). Actions read by name; only this file
 *  and client/lib/player/input.js know key codes. The photo camera's actions are their own map, as a Unity
 *  action map would be: its keys differ from the walk's (E/Q, left Shift, left Alt). */
export const KEY_BINDS = {
  left: ['KeyA', 'ArrowLeft'], right: ['KeyD', 'ArrowRight'],
  forward: ['KeyW', 'ArrowUp'], back: ['KeyS', 'ArrowDown'],
  jump: ['Space'], run: ['ShiftLeft', 'ShiftRight'], creep: ['AltLeft', 'AltRight'],
  rise: ['Space'], dive: ['KeyC', 'ControlLeft', 'ControlRight'],
  leave: ['KeyX'],
  rehearseDown: ['KeyX'], rehearseRecover: ['KeyR'],
  camUp: ['KeyE'], camDown: ['KeyQ'], camFast: ['ShiftLeft'], camFine: ['AltLeft'],
  zoomIn: ['BracketLeft'], zoomOut: ['BracketRight'],
};
const STICK = new Set(['left', 'right', 'forward', 'back']);
const BUTTONS = Object.keys(KEY_BINDS).filter(k => !STICK.has(k));
const NO_TOUCH = { moveX: 0, moveZ: 0, rise: false, dive: false };
const NO_XR = { active: false, fwd: 0, strafe: 0, jump: false };

/**
 * One action state from every source: keyboard key set, touch stick and buttons, standard pad, XR sticks.
 *  moveX/moveZ  the walk vector, length at most 1 (Godot Input.get_vector; Unity's DigitalNormalized 2D composite)
 *  axisX/axisZ  the same stick per axis, not normalized together (Godot Input.get_axis; Unity's Digital composite):
 *               helm, seat, flight and the photo camera, where W+D is full throttle AND full steer
 *  buttons      booleans, held state (edges are the caller's, see neutralLatch / createPadInput)
 * A pad or XR stick past MOVE_MIN overrides keys; a touch stick that is off centre does too.
 * Pass a scratch `out` on the frame loop to avoid per-frame allocations; every field is overwritten.
 */
export function actions(keys, touch = NO_TOUCH, pad = empty(), xr = NO_XR, out = {}) {
  const held = (action) => KEY_BINDS[action].some(code => keys.has(code));
  let x = Number(held('right')) - Number(held('left'));
  let z = Number(held('back')) - Number(held('forward'));
  if (touch.moveX || touch.moveZ) { x = touch.moveX; z = touch.moveZ; }
  if (moving(pad)) { x = pad.moveX; z = pad.moveZ; }
  const xrOn = !!xr?.active;
  if (xrOn && (Math.abs(xr.strafe) > MOVE_MIN || Math.abs(xr.fwd) > MOVE_MIN)) { x = xr.strafe; z = -xr.fwd; }
  out.axisX = Math.max(-1, Math.min(1, x));
  out.axisZ = Math.max(-1, Math.min(1, z));
  const length = Math.max(1, Math.hypot(x, z));
  out.moveX = x / length;
  out.moveZ = z / length;
  out.lookX = pad.lookX; out.lookY = pad.lookY;
  for (const b of BUTTONS) out[b] = held(b);
  const up = !!touch.rise || !!pad.jump || (xrOn && !!xr.jump);
  out.jump ||= up;
  out.rise ||= up;
  out.dive ||= !!touch.dive;
  out.run ||= !!pad.run;
  out.leave ||= !!pad.cancel;
  return out;
}
