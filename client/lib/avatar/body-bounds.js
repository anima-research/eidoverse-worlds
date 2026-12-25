// bodybounds — one sphere round a whole body, so a body outside the view, a mirror's or a lamp's isn't drawn there. A skinned
// mesh's own sphere is its bind pose's: a ragdoll, a tail or a spread wing leaves it. This one is made each frame from where
// every bone is, so it holds in any pose, for any body. Each camera asks for itself, so a body behind you still throws its
// shadow into view and still shows in a mirror.
import { Box3, Matrix4, Sphere, Vector3 } from 'three/webgpu';

const _box = new Box3(), _p = new Vector3(), _m = new Matrix4();

/** Cull `root`'s skinned meshes together, in whatever `renderer` draws. False (and nothing changed) for a body with none. */
export function cullAsOneBody(root, renderer) {
  const meshes = [], bones = new Map(), rest = new Box3();
  root.traverse((o) => { if (o.isSkinnedMesh) meshes.push(o); });
  for (const m of meshes) {
    if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
    rest.union(_box.copy(m.geometry.boundingBox).applyMatrix4(m.bindMatrix));
    m.skeleton.bones.forEach((b, i) => {
      const inverse = m.skeleton.boneInverses[i];
      bones.set(b, Math.max(bones.get(b) ?? 0, inverse.getMaxScaleOnAxis()));   // a bone may be bound in other units
      rest.expandByPoint(_p.setFromMatrixPosition(_m.copy(inverse).invert()));
    });
  }
  // no vertex is further from a bone that moves it than the whole body at rest, bones included, is across: a hand that floats
  // beside its body may hang on a bone a metre away
  const reach = rest.getSize(_p).length();
  if (!bones.size || !Number.isFinite(reach)) return false;
  const all = [...bones], sphere = new Sphere(); let at = -1;
  const now = () => {
    const frame = renderer.info.frame; if (frame === at) return sphere; at = frame;
    _box.makeEmpty(); let big = 0;
    for (const [b, unit] of all) { _box.expandByPoint(_p.setFromMatrixPosition(b.matrixWorld)); big = Math.max(big, b.matrixWorld.getMaxScaleOnAxis() * unit); }
    _box.getBoundingSphere(sphere); sphere.radius += reach * big;
    return sphere;
  };
  for (const m of meshes) { m.frustumCulled = true; m.intersectsFrustum = (frustum) => frustum.intersectsSphere(now()); }
  return true;
}
