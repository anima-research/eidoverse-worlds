const spots = new Map();
/** A component's host says what a click asks for by where it lands (a book: its right page turns on). `ask(id, hit)` answers with an action the
 *  thing offers, or null for its first. `hit`: {object, point, from}, the mesh, the point on it and the ray's origin, in the world. */
export const onSpot = (component, ask) => { spots.set(component, ask); };
/** The action a ray's hit asks for on a thing, or null. `bag`: the thing's components. */
export function askedAt(bag, id, hit) {
  for (const [component, ask] of spots) if (bag?.[component] != null && hit) { const a = ask(id, hit); if (a) return a; }
  return null;
}
