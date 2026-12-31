// Frozen log grammar for `physics.shape` (spec/PHYSICS.md §3.1; additive-only, never mutate existing variants):
//   [[minX, minY, minZ], [maxX, maxY, maxZ]] — bare AABB in local frame (legacy/default box, frozen forever)
//   {type, ..., pos?, q?} — tagged local-frame shape in metres:
//     box {half:[x,y,z]} | sphere {radius} | capsule/cylinder {radius, halfHeight} (+Y axis)
//     convex/mesh/compound {blob} ("sha256:<64 hex>" content address in the world blob store)

export const SHAPE_TYPES = ["box", "sphere", "capsule", "cylinder", "convex", "mesh", "compound"];
const KEYS = { box: ["half"], sphere: ["radius"], capsule: ["radius", "halfHeight"], cylinder: ["radius", "halfHeight"], convex: ["blob"], mesh: ["blob"], compound: ["blob"] };
export const BLOB_ADDRESS = /^sha256:[0-9a-f]{64}$/;
const MAX = 1e4;
const fin = (x) => typeof x === "number" && Number.isFinite(x);
const vec3 = (a) => Array.isArray(a) && a.length === 3 && a.every(fin) && a.every((x) => Math.abs(x) <= MAX);
const size = (x) => fin(x) && x > 0 && x <= MAX;

/** A bare box [[min], [max]] (finite, min ≤ max on every axis). */
export const isBoxShape = (s) => Array.isArray(s) && s.length === 2 && vec3(s[0]) && vec3(s[1]) && s[0].every((x, i) => x <= s[1][i]);

/** Why `s` isn't a shape (a sentence), or null when it is one. */
export function shapeError(s) {
  if (Array.isArray(s)) return isBoxShape(s) ? null : "a bare shape is a box [[minX, minY, minZ], [maxX, maxY, maxZ]]: two finite points, min ≤ max on every axis";
  if (!s || typeof s !== "object") return `a shape is a box [[min], [max]] or a tagged object {type: ${SHAPE_TYPES.join("|")}, …}`;
  const keys = typeof s.type === "string" && Object.hasOwn(KEYS, s.type) ? KEYS[s.type] : null;
  if (!keys) return `no shape type ${JSON.stringify(s.type)} (types: ${SHAPE_TYPES.join(", ")})`;
  for (const k of Object.keys(s)) if (k !== "type" && k !== "pos" && k !== "q" && !keys.includes(k)) return `a ${s.type} takes ${keys.join(", ")} (and pos?, q?), not '${k}'`;
  for (const k of keys) if (s[k] === undefined) return `a ${s.type} needs ${k}`;
  if (s.pos !== undefined && !vec3(s.pos)) return "pos is [x, y, z] in metres, in the thing's own frame";
  if (s.q !== undefined && !(Array.isArray(s.q) && s.q.length === 4 && s.q.every(fin) && Math.abs(Math.hypot(...s.q) - 1) < 1e-6)) return "q is a unit quaternion [x, y, z, w]";
  if (s.type === "box" && !(vec3(s.half) && s.half.every((x) => x > 0))) return "a box's half is [x, y, z]: positive half-extents in metres";
  if ((s.type === "sphere" || s.type === "capsule" || s.type === "cylinder") && !size(s.radius)) return `a ${s.type}'s radius is metres, > 0`;
  if ((s.type === "capsule" || s.type === "cylinder") && !(fin(s.halfHeight) && s.halfHeight >= 0 && s.halfHeight <= MAX)) return `a ${s.type}'s halfHeight is metres, ≥ 0`;
  if (keys[0] === "blob" && !(typeof s.blob === "string" && BLOB_ADDRESS.test(s.blob))) return `a ${s.type}'s geometry is a content address, "sha256:<64 hex>" (the authority bakes and stamps it), never inline`;
  return null;
}

/** Volume in m³ of a well-formed primitive (mass, when absent, is density × this); null for a blob shape, whose volume
 *  is its baked geometry's, or for anything that isn't a shape. */
export function shapeVolume(s) {
  if (shapeError(s)) return null;
  if (Array.isArray(s)) return (s[1][0] - s[0][0]) * (s[1][1] - s[0][1]) * (s[1][2] - s[0][2]);
  const r = s.radius, h = s.halfHeight;
  switch (s.type) {
    case "box": return 8 * s.half[0] * s.half[1] * s.half[2];
    case "sphere": return (4 / 3) * Math.PI * r * r * r;
    case "capsule": return Math.PI * r * r * 2 * h + (4 / 3) * Math.PI * r * r * r;
    case "cylinder": return Math.PI * r * r * 2 * h;
    default: return null;
  }
}
