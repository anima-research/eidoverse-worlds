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

const told = new Set(), known = new Map(); let toldIn;   // what "more" has told you, what each room has said of itself, and in which world
const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _d = new THREE.Vector3();
/** Where a thing is drawn now (it may be moving), else where the world has it. */
function poseOf(id) {
  const o = entities.get(id); if (!o?.parent) return worldPose(replica.st, id);
  o.updateWorldMatrix(true, false); o.matrixWorld.decompose(_p, _q, _s); return { pos: _p.toArray(), q: _q.toArray(), scale: _s.toArray() };
}
/** What a model says of itself (its `building` extras: rooms, doors, seats), read off the thing as it's drawn. */
function metaOf(_model, id) {
  let b = null; entities.get(id)?.traverse((o) => { b ??= o.userData?.building ?? null; });
  if (typeof b === 'string') try { b = JSON.parse(b); } catch { b = null; }   // Blender writes it as text
  return b;
}
/** The way your picture looks, not your body: ahead is where W takes you, right is where D does. */
function heading() { (renderer.xr?.isPresenting ? renderer.xr.getCamera() : camera).getWorldDirection(_d); return Math.atan2(_d.x, _d.z); }

/** The answer to `ask` ({part, at}) as text: one line, or a line each for a list. */
export function lookAround({ part = 'first', at = '' } = {}) {
  if (!net.joined || !replica.st) return 'This world hasn\'t loaded yet.';
  if (toldIn !== CONFIG.world) { told.clear(); known.clear(); toldIn = CONFIG.world; }
  const lines = describe({
    st: replica.st, now: serverNow(), sky: state.st?.sky, me: { pos: myState.pos.toArray(), yaw: heading(), seat: avatarMounts.get(CONFIG.name)?.to ?? null },
    people: [...remotes.values()].map((r) => ({ id: r.id, pose: r.buf[r.buf.length - 1] ?? null, stalled: r.stalled, presence: r.presence, declares: r.declares, blocked: isHidden(r.id), seat: avatarMounts.get(r.id)?.to ?? null })),
    poseOf, sizeOf: modelSize, metaOf,
  }, { part, at, told, known });
  return lines.map((l) => l.text).join(part === 'all' ? '\n' : ' ');
}
