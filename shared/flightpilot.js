import { MOVE_MIN, keyLabel } from './input.js';

/** Control authority, per second, at the stick's full deflection. levelReturn
 *  applies only with the stick CENTRED: an autoleveller that fights a held turn
 *  is rails, not stability. */
export const DEFAULT_AUTHORITY = {
  bankRate: 2.6,
  maxBank: 1.15,
  pitchRate: 1.5,
  maxPitch: 0.7,
  turnPerBank: 1.5,
  levelReturn: 1.1,
};

/**
 * One frame of piloting.
 *
 * @param {object} input  the action state (shared/input.js actions()): axisX banks (right +), axisZ pitches
 *                        (forward, i.e. W, is nose down), jump flaps, run spoils, rehearseDown/rehearseRecover
 * @param {{bank?:number, pitch?:number}} state   flight state (read-only here)
 * @param {number} dt             seconds
 * @param {{authority?:object}} [opts]
 * @returns {{bank:number, pitch:number, yawRate:number, flap:boolean,
 *            spoil:boolean, edges:string[]}}
 *   `edges` names one-shot intents the caller must debounce (rehearsal
 *   events), because a held key is not a repeated event.
 */
export function pilotInput(input, state, dt, opts = {}) {
  const A = { ...DEFAULT_AUTHORITY, ...(opts.authority || {}) };

  let bank = state.bank ?? 0;
  let pitch = state.pitch ?? 0;

  // a stick inside MOVE_MIN is centred: the autoleveller only acts hands-off (a key is -1, 0 or 1)
  const bx = input.axisX ?? 0;
  if (Math.abs(bx) > MOVE_MIN) bank += A.bankRate * dt * bx;
  else {
    const back = Math.min(Math.abs(bank), A.levelReturn * dt);
    bank -= Math.sign(bank) * back;
  }
  bank = clamp(bank, -A.maxBank, A.maxBank);

  const pz = input.axisZ ?? 0;
  if (Math.abs(pz) > MOVE_MIN) pitch += A.pitchRate * dt * pz;
  else {
    const back = Math.min(Math.abs(pitch), A.levelReturn * dt);
    pitch -= Math.sign(pitch) * back;
  }
  pitch = clamp(pitch, -A.maxPitch, A.maxPitch);

  const yawRate = A.turnPerBank * bank;

  const edges = [];
  if (input.rehearseDown) edges.push('down');
  if (input.rehearseRecover) edges.push('recover');

  return {
    bank, pitch, yawRate,
    flap: !!input.jump,
    spoil: !!input.run,
    edges,
  };
}

export { airspeedAfter } from './flight.js';

/** Human-readable key hint for a HUD, read from the binding table (shared/input.js). */
export function pilotHelp() {
  const k = (id) => keyLabel(id);
  return [
    `${k('forward')}/${k('back')}  nose down / up (trade altitude for speed)`,
    `${k('left')}/${k('right')}  bank left / right (a banked wing turns)`,
    `${k('run')}  spoil -- bleed altitude without gaining speed`,
    `${k('jump')}  flap (expensive: -2/s stamina, you are a glider)`,
    `${k('rehearseDown')}  rehearse DOWN   ${k('rehearseRecover')}  rehearse RECOVER`,
  ].join('\n');
}

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
