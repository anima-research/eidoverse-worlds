// ovalspot — a spotlight stretched unevenly shines an oval (Blender's way: "Non-square spot lamps are achieved by scaling the lamp",
// its tracker #48252; Cycles draws it since 3.5). Godot, Unity, three.js and glTF have round cones only, and glTF says a scale
// changes no light, so an even scale here changes only the drawn icon, as ever.
//
// Its angle is the WIDER axis's: the other narrows in proportion, tan(narrow) = tan(angle) × ratio. So nothing is lit outside the
// round cone of that angle, which is why the shadow camera, the caster culling and the range need no word of this. In the beam a
// point's sideways place is divided by the ratios and then judged by the round cone's own test, soft edge and all.
//
// Only a light that stands alone, by its own scale. On a thing with a model or a mesh the scale is the body's, and what a light
// hangs under stretches that thing, not the beam: a streetlight made taller keeps its round pool of light.
//
// It is in the lit programs from the first oval spot (lightfeatures.js 'oval'). Beside one, a round spot still takes three's own
// cosine, not a recomputed one.
import { THREE } from '../core.js';
import { If, float, positionWorld, renderGroup, uniform, vec3, vec4 } from 'three/tsl';

const EVEN = 1e-3, THIN = 0.05;   // a scale this near even is even (a pose read back from a matrix); the thinnest beam, of its width
/** A scale's [x, y] shares of the wider axis, or null for an even one. */
export function ovalOf(scale) {
  const x = Math.abs(scale?.x ?? scale?.[0] ?? 1), y = Math.abs(scale?.y ?? scale?.[1] ?? 1), m = Math.max(x, y);
  return !(m > 0) || !Number.isFinite(m) || Math.abs(x - y) <= EVEN * m ? null : [Math.max(THIN, x / m), Math.max(THIN, y / m)];
}
/** The oval of the light on `host` (its object), or of one not drawn yet, by its record's scale. */
export const ovalOfHost = (host, scale = null) => (host ? (host.userData?.empty ? ovalOf(host.scale) : null) : scale == null ? null : ovalOf(scale));

/** three's penumbra for a spot whose edge starts to soften at `inner`, as its GLTFLoader maps it. */
export const penumbraOf = ({ angle, inner }) => (angle > 0 ? Math.min(1, Math.max(0, (angle - (inner ?? 0)) / angle)) : 0);
const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3();
/** Tell a SpotLight its oval (null: round) and turn, once its position is written. */
export function aimOval(light, oval, q) {
  const o = light.userData.oval ??= { on: 0, toBeam: new THREE.Matrix4() }; o.on = oval ? 1 : 0; if (!oval) return;
  const p = light.position; _x.set(1 / oval[0], 0, 0).applyQuaternion(q); _y.set(0, 1 / oval[1], 0).applyQuaternion(q); _z.set(0, 0, -1).applyQuaternion(q);
  o.toBeam.set(_x.x, _x.y, _x.z, -_x.dot(p), _y.x, _y.y, _y.z, -_y.dot(p), _z.x, _z.y, _z.z, -_z.dot(p), 0, 0, 0, 1);
}
/** The cosine the round cone's test is given: off the beam's axis, with x and y already divided by the oval's shares. */
const cosine = (p) => p.z.div(p.length().max(1e-6));
/** The same for a lamp of the grid (clusterlights.js): `X`, `Y` the lamp's right and up, `axis` toward it, `share` the oval, `off` lamp → here. */
export const loopOval = (X, Y, axis, share, off) => cosine(vec3(off.dot(X).div(share.x), off.dot(Y).div(share.y), off.dot(axis).negate()));

// three's SpotLightNode asks here for its cone. The world's scene and its twins by feature; a room copied for a bake or a
// reflection has plain lights nodes, and there a light that was told an oval has one
if (THREE.SpotLightNode) {
  const round = THREE.SpotLightNode.prototype.getSpotAttenuation;
  THREE.SpotLightNode.prototype.getSpotAttenuation = function (builder, angleCosine) {
    const light = this.light, f = builder.lightsNode?.features;
    if (!light?.userData || !(f ? f.has('oval') : light.userData.oval)) return round.call(this, builder, angleCosine);
    const o = light.userData.oval ??= { on: 0, toBeam: new THREE.Matrix4() };
    const on = uniform(0).setGroup(renderGroup).onRenderUpdate(() => o.on), M = uniform(new THREE.Matrix4()).setGroup(renderGroup).onRenderUpdate(() => o.toBeam);
    const cos = float(angleCosine).toVar(); If(on.greaterThan(0), () => { cos.assign(cosine(M.mul(vec4(positionWorld, 1)).xyz)); });
    return round.call(this, builder, cos);
  };
}
