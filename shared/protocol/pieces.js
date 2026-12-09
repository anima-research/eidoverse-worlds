// pieces — parent {to, piece: true} marks a child as part of its parent (Godot's Node.owner, stored on the child; see
// componentspec's parent.piece). The thing is the nearest ancestor-or-self that isn't a piece. Unmarked children (cargo,
// a socket's occupant) are things of their own, so a world with no marks reads as before.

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
/** Is `id` a piece of a thing that exists (fold state)? */
export const isPieceIn = (st, id) => thingIn(st, id) !== id;
