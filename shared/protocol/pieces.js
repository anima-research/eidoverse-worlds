// pieces — parent {to, piece: true} marks a child as part of its parent (Godot's Node.owner, stored on the child; see
// componentspec's parent.piece). The thing is the nearest ancestor-or-self that isn't a piece. Unmarked children (cargo,
// a socket's occupant) are things of their own, so a world with no marks reads as before.
import { BODY_COMPONENTS } from "./componentspec.js";

/** The thing `id` is part of. `parentOf(k)`: k's parent component, null when it has none, undefined when k doesn't exist. */
export function thingOf(parentOf, id) {
  let at = id;
  for (let n = 0; n < 32; n++) {
    const p = parentOf(at);
    if (p?.piece !== true || typeof p.to !== "string" || p.to === id || parentOf(p.to) === undefined) return at;
    at = p.to;
  }
  return at;
}
/** Build mode's click on `hit` with `selected` the current pick: the thing first, then (clicked again) the piece under the
 *  pointer, as Unity's scene view picks a selection base ("First click selects the base / Second click selects the
 *  topmost", SceneViewPicking.cs). Alt can't be the modifier here: Alt+drag orbits the edit camera. */
export function clickPick(hit, selected, thingOfHit) {
  const t = thingOfHit(hit);
  return t !== hit && selected !== t && selected !== hit ? t : hit;
}
/** thingOf on the authority's fold state ({entities: {id: {c}}}). */
export const thingIn = (st, id) => thingOf((k) => { const e = st?.entities?.[k]; return e ? e.c.parent ?? null : undefined; }, id);
/** thingOf on a view's entities ({id: {parent?}}): the client's and agents' records. */
export const thingInView = (ents, id) => thingOf((k) => { const e = ents?.[k]; return e ? e.parent ?? null : undefined; }, id);

const qrot = ([x, y, z, w], [vx, vy, vz]) => { const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)]; };
const r6 = (v) => Math.round(v * 1e6) / 1e6, r3 = (v) => Math.round(v * 1e3) / 1e3;
const toBody = (k) => BODY_COMPONENTS.includes(k) || k.startsWith("motion:");
/** "Set origin here": the writes that move a thing's origin to `p` (its own frame, before scale) and leave everything
 *  where it is in the world, as Godot's or Resonite's "insert parent" does. The thing keeps its id, behaviour, motion and
 *  whole transform; what it draws (BODY_COMPONENTS) moves to a new body piece the first time; every child shifts by −p.
 *  `rec` is the thing's fold record ({transform, parent?, model?, …components}); `kids` its children as [[id, record]].
 *  Returns {body: components | null, bodyTransform, drop: [names], transform, kids: [[id, transform]]}, or {refused: why} for what this
 *  can't carry yet: then the caller keeps the old pivot. */
export function originPlan(rec, kids, p) {
  const c = rec ?? {}, why = [];
  if (c.physics?.kind === "dynamic") why.push("it is dynamic, and physics can't move a dynamic thing with pieces yet");
  if (["orbit", "path"].includes(c.motion?.type)) why.push(`it has ${c.motion.type === "orbit" ? "an orbit" : "a path"} that is laid out around where it stands`);
  if (c.openable?.part || c.motion?.part) why.push("a part of its model moves");
  if (c.structure != null) why.push("it is a building");
  if (c.home != null) why.push("it has a home position");
  if (kids.some(([, k]) => k?.socket?.part)) why.push("a socket rides a part of its model");
  if (why.length) return { refused: why.join(", and ") };
  const t = c.transform ?? {}, pos = t.pos ?? [0, 0, 0], q = t.q ?? [0, 0, 0, 1], s = t.scale ?? [1, 1, 1];
  const moved = Object.keys(c).filter(toBody), body = moved.length ? Object.fromEntries(moved.map((k) => [k, c[k]])) : null;
  // the authority keeps a position to the millimetre: round the new origin first, then shift by what it really moved, so
  // what it draws doesn't creep a millimetre per gesture (exact for an unturned, unscaled thing; under 0.5 mm otherwise)
  const off = qrot(q, [0, 1, 2].map((i) => p[i] * s[i])), at = pos.map((v, i) => r3(v + off[i]));
  const d = qrot([-q[0], -q[1], -q[2], q[3]], at.map((v, i) => v - pos[i])).map((v, i) => v / (s[i] || 1));
  const shift = (tr) => ({ ...tr, pos: [0, 1, 2].map((i) => r6((tr?.pos?.[i] ?? 0) - d[i])) });
  return { body, drop: [...moved, ...(c.pivot !== undefined ? ["pivot"] : [])],
    bodyTransform: { pos: d.map((v) => r6(-v)), q: [0, 0, 0, 1], scale: [1, 1, 1] },
    transform: { pos: at, q, scale: s }, kids: kids.map(([id, k]) => [id, shift(k?.transform)]) };
}
