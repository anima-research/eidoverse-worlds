// decal — a picture projected onto the solid things inside its box, Godot's Decal: a rug stain, a poster on a curved wall, a painted
// arrow on the ground. What a stored value means, for every reader; client/lib/realize/decals.js draws it.
//
// The box is `size` metres about the thing's origin, turned and scaled with the thing. The picture is seen looking down the box's
// -Y, its right along +X and its top toward -Z, stretched to size x by size z; size y is how deep it reaches, half of it each way.
import { mediaTier } from './media-src.js';
import { COMPONENTS } from './protocol/component-spec.js';
import { PICTURE_DESCRIPTION_MAX } from './picture.js';
import { quoted, fileWords } from './text.js';

const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const SPEC = COMPONENTS.decal;
/** The decal a stored bag draws, every default filled in, or null when it draws nothing. A wrong field reads as its default. */
export function decalOf(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v) || mediaTier(v.texture, 'image').tier === 'bad') return null;
  const { min, max } = SPEC.ranges.size;
  return { texture: v.texture, size: Array.isArray(v.size) && v.size.length === 3 && v.size.every((x) => fin(x) && x > 0) ? v.size.map((x) => Math.min(max, Math.max(min, x))) : [...SPEC.defaults.size],
    modulate: Number.isInteger(v.modulate) && v.modulate >= 0 && v.modulate <= 0xffffff ? v.modulate : 0xffffff, opacity: fin(v.opacity) ? Math.min(1, Math.max(0, v.opacity)) : 1 };
}
/** The one line look() carries for a decal: what its maker said it shows; never anything about pixels. */
export function describeDecal(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'a decal (malformed declaration)';
  const said = typeof v.description === 'string' && v.description.trim() ? v.description : null;
  let file = 'no file'; if (typeof v.texture === 'string') { file = v.texture.split('/').pop(); if (/^https:/i.test(v.texture)) try { file = new URL(v.texture).hostname; } catch { file = 'a link'; } }
  const tail = decalOf(v) ? '' : ' (not shown: invalid declaration)';
  return said ? `a decal on the surface there: ${quoted(said, PICTURE_DESCRIPTION_MAX)}${tail}` : `a decal on the surface there (${fileWords(file)})${tail}`;
}
