import { LOCOMOTION_SLOTS } from './clip-defs.js';

/** Who one viewer has hidden or muted: the one place that answers it, for the browser (client/lib/hidden.js) and for
 *  an agent (mcpl/agent.ts). It lives on the viewer's side. The server is told who (`unheard`), in
 *  memory for the connection: it sends the viewer none of their voice and takes them for blocked at the viewer's body.
 *  People are kept by server identity (u-…). `who` below is that identity or a display name: a name is read through `idOf`
 *  and, for someone who isn't here, as the name they had when they were hidden.
 *  A guest's identity ends with their connection, so a guest is also known by `session`, their page's own id: it follows
 *  them through a reconnect and ends when their page does. A guest's record is dropped after GUEST_MS. */
export const GUEST_MS = 24 * 3600 * 1000;
const FROM_HIDDEN = new Set(['arrive', 'presence', 'drive']);
const isRec = (r) => !!r && typeof r === 'object' && typeof r.name === 'string' && (r.hide === true || r.mute === true);

export function makeHidden({ load = () => null, save = () => {}, idOf = () => null, now = () => Date.now() } = {}) {
  let stored = null; try { stored = load(); } catch { }
  const people = new Map(Object.entries(stored && typeof stored === 'object' ? stored : {})
    .filter(([, r]) => isRec(r) && !(r.guest && !(now() - r.at < GUEST_MS))));
  const keep = () => save(Object.fromEntries(people));
  const idFor = (who) => { if (people.has(who)) return who;
    const id = idOf(who); if (id) return id;
    for (const [k, r] of people) if (r.name === who) return k;
    return null; };
  const rec = (who) => (people.size && typeof who === 'string' ? people.get(idFor(who)) : undefined);
  const ids = (what) => [...people].filter(([, r]) => r[what]).map(([id]) => id);
  return {
    isHidden: (who) => rec(who)?.hide === true,
    /** their voice isn't heard: muted, or hidden */
    isMuted: (who) => { const r = rec(who); return !!r && (r.hide === true || r.mute === true); },
    /** `what`: 'hide' | 'mute'. Returns whether anything changed. */
    set(id, what, on, { name = null, guest = false, session = null } = {}) {
      const was = people.get(id); if ((was?.[what] === true) === on) return false;
      const r = was ?? { name: String(name ?? id), at: now(), ...(guest ? { guest: true, ...(session ? { session } : {}) } : {}) };
      if (on) { r[what] = true; if (name) r.name = String(name); } else delete r[what];
      if (isRec(r)) people.set(id, r); else people.delete(id);
      keep(); return true;
    },
    /** Someone is here: a hidden guest back on a new connection is still hidden. Returns whether that moved a record to `id`. */
    meet(id, session) {
      if (!id || !session || people.has(id)) return false;
      for (const [k, r] of people) if (r.session === session) { people.delete(k); people.set(id, r); keep(); return true; }
      return false;
    },
    idFor,
    /** Is this message something a hidden person sent? The server stamps what one person sends the others with `byActor`, so a
     *  kind of message nobody has thought of yet is dropped too. What gets through: that they are here, that they go, the thing
     *  they drive, and the end of a drag (it only lets go). Their poses come unstamped, all in one frame: plainPose. */
    drops: (msg) => !!msg.byActor && people.get(msg.byActor)?.hide === true && !FROM_HIDDEN.has(msg.type) && !(msg.type === 'bodydrag' && msg.end),
    /** what the server is told (docs/reference/WIRE.md) */
    unheard: () => ({ type: 'unheard', hidden: ids('hide'), muted: ids('mute') }),
    list: () => [...people].map(([id, r]) => ({ id, name: r.name, hide: r.hide === true, mute: r.mute === true, guest: r.guest === true })),
  };
}

/** What is left of a hidden person's pose: where they stand, sit or walk. Their gestures, held poses, size, hands, wings and
 *  reaches aren't in it. `use` stays: it runs a thing in the world, which isn't hidden. */
export function plainPose(pose) {
  if (!pose || typeof pose !== 'object') return pose;
  const out = {};
  for (const k of ['p', 'yaw', 'q', 'speed', 'seat', 'climb', 'support', 'posture', 'v', 'presence', 'use', 't', 'seq']) if (pose[k] !== undefined) out[k] = pose[k];
  out.clip = LOCOMOTION_SLOTS.has(pose.clip) || pose.clip === 'ragdoll' ? pose.clip : 'idle';
  return out;
}
