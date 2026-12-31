// Route stereo ArrayCameras ('xr') and mirror cameras (userData.renderLane) to separate three r186 _objects passId maps.
// Sharing the default map rebuilds/recompiles render objects on every desktop/XR switch or mirror pass because
// stereo cameras and mirror lighting change the cache key.
const isStereo = (camera) => camera?.isArrayCamera === true && camera.cameras.length > 0;

export function separateXRPass(renderer) {
  const objects = renderer?._objects;
  if (!objects || objects.__xrPass || typeof objects.get !== 'function') return false;
  const get = objects.get.bind(objects);
  objects.get = function (object, material, scene, camera, lightsNode, renderContext, clippingContext, passId) {
    // three's own rebuild re-enters get() with the passId it was given: prefix once
    const lane = isStereo(camera) ? 'xr' : camera?.userData?.renderLane;
    if (lane && !(typeof passId === 'string' && passId.startsWith(lane))) passId = passId ? `${lane}:${passId}` : lane;
    return get(object, material, scene, camera, lightsNode, renderContext, clippingContext, passId);
  };
  objects.__xrPass = true;
  return true;
}

/** Run a stereo warm through three's OWN XR camera and its persistent eye cameras (renderer.xr._cameras): r186 binds
 *  the stereo uniforms to whichever ArrayCamera built a shader last, so a stand-in camera froze head tracking
 *  (test/client/xr-eye-binding-probe.mjs). Before a session the XR camera has no eyes, so the two are pushed for the
 *  warm's duration and taken out if no session started meanwhile; a session before its first pose is skipped. Overlapping warms share them: only the last one
 *  out takes them back, and never while presenting. */
const eyeHolds = new WeakMap();
export async function withXREyes(renderer, fn) {
  const xr = renderer.xr, cam = xr.getCamera();
  const held = eyeHolds.get(cam) ?? 0;
  if (cam.cameras.length > 0 && held === 0) return fn(cam);
  if (xr.isPresenting && held === 0) return undefined;
  const eyes = (xr._cameras ?? []).slice(0, 2);
  if (eyes.length !== 2) throw new Error('withXREyes: renderer.xr._cameras is not the two persistent eyes (three changed?)');
  if (held === 0) cam.cameras.push(...eyes);
  eyeHolds.set(cam, held + 1);
  try { return await fn(cam); }
  finally {
    const left = (eyeHolds.get(cam) ?? 1) - 1;
    eyeHolds.set(cam, left);
    if (left === 0 && !xr.isPresenting && cam.cameras[0] === eyes[0] && cam.cameras.length === 2) cam.cameras.length = 0;
  }
}
