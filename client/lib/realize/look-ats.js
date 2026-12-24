import { THREE, camera } from '../core.js';
import { bus, CONFIG } from '../base.js';
import { identityOf } from '../net.js';
import { dec } from '../../../shared/protocol/names.js';
import { entities, bags, findPart } from '../world.js';
import { claimPartRest, releasePartRest } from '../parts.js';
import { remotes } from '../player/remotes.js';
import { evalLookAt } from '../../../shared/look-at.js';

const live = new Map();
export const _lookats = live;
const _p = new THREE.Vector3(), _t = new THREE.Vector3(), _fq = new THREE.Quaternion(), _eye = new THREE.Vector3(), _hd = new THREE.Vector3();
let last = performance.now();

function targetOf(la, from) {
  const T = la.target; const range = Number.isFinite(la.range) ? la.range : 12;
  if (T === '@viewer') return camera.getWorldPosition(_t).toArray();
  if (T === '@nearest' || /^u-/.test(T)) {
    let best = null, bd = range;
    const consider = (p) => { const d = Math.hypot(p[0] - from[0], p[1] - from[1], p[2] - from[2]); if (d <= bd) { bd = d; best = p; } };
    if (T === '@nearest' || T === identityOf(CONFIG.name)) consider(camera.getWorldPosition(_t).toArray());
    for (const [rid, r] of remotes) { if (!r.avatar?.root) continue; if (T !== '@nearest' && identityOf(rid) !== T) continue;
      const h = r.avatar.headWorldPosition?.(_hd), p = r.avatar.root.position;
      consider(h ? h.toArray() : [p.x, p.y + 1.5, p.z]); }
    return best;
  }
  const o = entities.get(dec(T) ?? T); if (!o) return null;
  const off = Array.isArray(la.offset) && la.offset.length === 3 ? la.offset : [0, 0, 0];
  return o.localToWorld(_t.set(off[0], off[1], off[2])).toArray();
}

/** Per frame, after motion. */
export function tickLookAt() {
  const now = performance.now(); const dt = Math.min(0.25, (now - last) / 1000); last = now;
  const seen = new Set();
  camera.getWorldPosition(_eye);
  for (const [id, bag] of bags()) {
    for (const key in bag) {
      if (key !== 'look-at' && !key.startsWith('look-at:')) continue;
      const la = bag[key]; if (!la || typeof la !== 'object' || typeof la.target !== 'string') continue;
      const obj = entities.get(id); if (!obj) continue;
      const here = obj.userData.mountedTo ? obj.getWorldPosition(_p) : obj.position;
      if (here.distanceToSquared(_eye) > 8100) continue;
      const part = key === 'look-at' ? null : key.slice(8);
      const node = part ? findPart(obj, part) : obj; if (!node || !node.parent) continue;
      const k = `${id}\u0000${key}`; seen.add(k);
      let h = live.get(k);
      if (!h || h.node !== node) {
        if (h?.part) releasePartRest(h.node, 'lookat');
        const rest = part ? claimPartRest(node, 'lookat').quat.slice() : node.quaternion.toArray();
        h = { node, part: !!part, rest, q: null }; live.set(k, h);
      } else if (!part && !node.quaternion.equals(_fq.fromArray(h.q ?? h.rest))) h.rest = node.quaternion.toArray();
      node.parent.getWorldQuaternion(_fq); node.getWorldPosition(_p);
      const at = _p.toArray(); const target = targetOf(la, at);
      const r = evalLookAt({ rest: h.rest, frame: _fq.toArray(), at, target, la, prev: h.q ?? h.rest, dt });
      h.q = r.q; node.quaternion.fromArray(r.q);
    }
  }
  for (const [k, h] of live) if (!seen.has(k)) { live.delete(k); if (h.part) releasePartRest(h.node, 'lookat'); else if (h.node.parent) h.node.quaternion.fromArray(h.rest); }
}
bus.on('world-reset', () => { for (const h of live.values()) if (h.part) releasePartRest(h.node, 'lookat'); live.clear(); });
