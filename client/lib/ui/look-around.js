// look-around.js — /look and /where: what's around you, said in chat (shared/describe.js, the look tool's own sentences).
// Loaded the first time somebody asks.
import { THREE, camera, renderer } from '../core.js';
import { CONFIG } from '../base.js';
import { net, replica } from '../net.js';
import { state } from '../state.js';
import { entities, avatarMounts } from '../world.js';
import { remotes } from '../player/remotes.js';
import { myState } from '../player/controller.js';
import { modelSize } from '../realize/models.js';
import { isHidden } from '../hidden.js';
import { serverNow } from '../server-clock.js';
import { worldPose } from '../../../shared/protocol/sim-layer.js';
import { describe } from '../../../shared/describe.js';

const SIDES = 'ew-look-sides';
const told = new Set(); let toldIn;   // what "more" has told you, and in which world
const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _d = new THREE.Vector3();
/** Where a thing is drawn now (it may be moving), else where the world has it. */
function poseOf(id) {
  const o = entities.get(id); if (!o?.parent) return worldPose(replica.st, id);
  o.updateWorldMatrix(true, false); o.matrixWorld.decompose(_p, _q, _s); return { pos: _p.toArray(), q: _q.toArray(), scale: _s.toArray() };
}
/** The way your picture looks, not your body: 12 o'clock is where W takes you, 3 where D does. */
function heading() { (renderer.xr?.isPresenting ? renderer.xr.getCamera() : camera).getWorldDirection(_d); return Math.atan2(_d.x, _d.z); }

/** The answer to `ask` ({part, at}) as text: one line, or a line each for a list. */
export function lookAround({ part = 'first', at = '' } = {}) {
  if (!net.joined || !replica.st) return 'This world hasn\'t loaded yet.';
  if (toldIn !== CONFIG.world) { told.clear(); toldIn = CONFIG.world; }
  const lines = describe({
    st: replica.st, now: serverNow(), sky: state.st?.sky, me: { pos: myState.pos.toArray(), yaw: heading(), seat: avatarMounts.get(CONFIG.name)?.to ?? null },
    people: [...remotes.values()].map((r) => ({ id: r.id, pose: r.buf[r.buf.length - 1] ?? null, stalled: r.stalled, presence: r.presence, declares: r.declares, blocked: isHidden(r.id), seat: avatarMounts.get(r.id)?.to ?? null })),
    poseOf, sizeOf: modelSize,
  }, { part, at, told, sides: sidesOn() });
  return lines.map((l) => l.text).join(part === 'all' ? '\n' : ' ');
}
const sidesOn = () => { try { return localStorage.getItem(SIDES) === '1'; } catch { return false; } };
/** Say directions by the clock, or as left and right; kept on this device. */
export function setSides(on) { try { localStorage.setItem(SIDES, on ? '1' : '0'); } catch { /* private mode */ } }
