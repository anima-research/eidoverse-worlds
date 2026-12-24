// live-edit — a value seen while it is still being dragged, by whoever drags it and by everyone here (docs/reference/WIRE.md
// `drag`). Both sides show it the same way: over the log's view (state.js preview), where every reader finds it.
import { THREE, scene } from '../core.js';
import { bus } from '../base.js';
import { entities, drawnBagOf } from '../world.js';
import { preview, endPreview } from '../state.js';
import { sendDragged } from '../net.js';
import { idOut } from '../../../shared/protocol/view.js';
import { isFiniteVec3 } from '../../../shared/protocol/is.js';
import { transformOf } from '../../../shared/requests.js';
import { CLAIM_MS, REPEAT_MS, SAMPLE_MS, SETTLE_MS } from '../../../shared/live-edit.js';
import * as Edits from './writes.js';

/** [{id, comp, value}] → Map(id as the page spells it → {comp: value}). */
function byThing(ops) {
  const out = new Map();
  for (const { id, comp, value } of ops) { const k = idOut(id); out.set(k, { ...out.get(k), [comp]: value }); }
  return out;
}

// ---- mine ----
/** One drag of values, of one thing or many. */
export function liveEdit() {
  const me = {}, on = new Map();   // thing → the hold it has on that thing's pose (writes.js), 0 for none
  let ops = [], at = -Infinity, timer = 0;
  const say = () => { clearTimeout(timer); at = performance.now(); sendDragged(ops); timer = setTimeout(say, REPEAT_MS); };
  return {
    /** Has a newer edit taken the pose of a thing this drags? */
    overtaken: () => [...on].some(([id, gen]) => gen && !Edits.holds(gen, id)),
    show(next) {
      ops = next;
      for (const [id, values] of byThing(ops)) {
        const pose = Object.keys(values).filter((k) => k === 'transform' || k === 'mesh');
        if (!on.has(id) || (pose.length && !Edits.holds(on.get(id), id))) on.set(id, pose.length ? Edits.hold([id], pose) : 0);
        preview(me, id, values);
      }
      const wait = at + SAMPLE_MS - performance.now();
      clearTimeout(timer); if (wait <= 0) say(); else timer = setTimeout(say, wait);
    },
    /** Let go. What it ended on stays shown until the log says it, or `reply` (the write's) refuses it; with no write, everything goes back now. */
    end(reply = null) {
      clearTimeout(timer); sendDragged(reply ? ops : [], true);
      const held = new Map([...on].map(([id, gen]) => [id, reply ? Edits.poseHeldBy(id) : gen]));
      const back = () => { for (const [id, gen] of held) { endPreview(me, id, { quiet: Edits.poseHeldBy(id) !== gen }); if (!reply) Edits.putBack(gen, [id]); } };
      // taken: the log's own word on it ends the preview (state.js), and may come after the answer; the old value would show between them
      if (reply) reply.then((r) => { if (r?.ok) setTimeout(back, SETTLE_MS); else back(); }, back); else back();
    },
  };
}

// ---- everyone else's ----
const claims = new Map();   // thing → { by, box }: who is dragging it now
const timers = new Map();   // key(by, thing) → what ends that preview: the drag's silence, or a release the log hasn't answered
const key = (by, id = '') => `${by}\n${id}`;
const told = () => bus.emit('claims', claimsNow());
const later = (k, fn, ms) => { clearTimeout(timers.get(k)); timers.delete(k); if (ms) timers.set(k, setTimeout(() => { timers.delete(k); fn(); }, ms)); else fn(); };
/** Probe/Hierarchy surface: who is editing what right now, by id. */
export const claimsNow = () => Object.fromEntries([...claims].map(([id, c]) => [id, c.by]));
const makeBox = () => { const b = new THREE.Box3Helper(new THREE.Box3(), 0xe0a33a); b.userData.noCamCollide = b.userData.overlay = true; scene.add(b); return b; };
function claim(id, by) {
  if (Edits.clientLevelFor(id) === 'none') return;   // sent for its solid shape alone (a hidden floor): it moves underfoot, and is neither boxed nor named
  const obj = entities.get(id), was = claims.get(id), c = was ?? { box: obj ? makeBox() : null };
  if (was?.by !== by) { c.by = by; claims.set(id, c); told(); }
  if (!obj || !c.box) return;
  obj.updateWorldMatrix(true, true); c.box.box.setFromObject(obj);
  if (c.box.box.isEmpty()) c.box.box.setFromCenterAndSize(obj.getWorldPosition(new THREE.Vector3()), new THREE.Vector3(0.4, 0.4, 0.4));   // a bare lamp has nothing to box
}
/** `by`'s drag of a thing is over: the log's value is back in `ms` (0: now), unless the log speaks first. */
function letGo(id, by, ms) {
  const c = claims.get(id); if (c?.by === by) { claims.delete(id); c.box?.removeFromParent(); c.box?.dispose(); told(); }
  later(key(by, id), () => endPreview(key(by), id), ms);
}
/** A pose sample (the gizmo's, a drag in the view) as the transform it stands for. */
function poseOp({ id, pos, yaw, q, scale }) {
  const c = id == null || id === '@world' ? null : drawnBagOf(id), t = c?.transform;
  return c ? [{ id, comp: 'transform', value: transformOf({ ...t, scale3: t?.scale }, { pos: isFiniteVec3(pos) ? pos : null, q, yaw, scale }) }] : [];
}
bus.on('drag', (m) => {
  const by = String(m.by ?? ''), things = byThing(m.ops ?? poseOp(m));
  for (const [id, values] of things) { preview(key(by), id, values); claim(id, by); later(key(by, id), () => letGo(id, by, 0), CLAIM_MS); }
  if (!m.end) return;
  if (things.size) for (const id of things.keys()) letGo(id, by, SETTLE_MS);
  else for (const k of [...timers.keys()]) if (k.startsWith(key(by))) letGo(k.slice(key(by).length), by, 0);
});
const over = (gone) => { for (const k of [...timers.keys()]) { const i = k.indexOf('\n'), by = k.slice(0, i), id = k.slice(i + 1); if (gone(by, id)) letGo(id, by, 0); } };
bus.on('snapshot-adopted', () => over(() => true));
bus.on('view-adopted', () => over((by, id) => id !== '@world' && !drawnBagOf(id)));   // hidden from me in the middle of it
bus.on('participant-teardown', (who) => over((by) => by === String(who)));
