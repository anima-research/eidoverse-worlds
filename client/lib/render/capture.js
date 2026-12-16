import { THREE, renderer, scene, camera } from '../core.js';
import { renderWorld } from './render.js';

/** Render the live scene through the live camera and read the frame back
 *  as a PNG data URL. Throws on a readback under 2000 characters (a context that
 *  has not produced a frame yet answers with a blank canvas, silently); a blank
 *  canvas large enough to encode past that is not caught. */
export function captureFrame() {
  // a handled GPU loss: the canvas still holds the LAST frame, and a readback would pass it off as now
  if (globalThis.__gpuLost?.fired) throw new Error('GPU lost: no frame to capture');
  // A deferred shader link skips its object's draw (syncgate.js), and the frame sent is the only one: so the draw
  // runs in the sync gate's one-shot scope, where every link (except a giant > 400 KB program) completes before draw.
  const gate = globalThis.__syncGate;
  if (gate?.oneShot) gate.oneShot(renderWorld); else renderWorld();
  const url = renderer.domElement.toDataURL('image/png');
  if (url.length < 2000) throw new Error('empty frame readback');
  return url;
}

let compiling = null;
/** True while a prepareCapture() compile or giant-link wait is in flight. */
export const isPreparingCapture = () => compiling !== null;

/** Compile what a capture would draw, off the main thread where the driver can (compileAsync), then wait for any
 *  giant (> 400 KB) links (whenGiantLinked) so the capture's draw finds its programs linked instead of deferring or
 *  blocking on them. One compile runs at a time; a failure leaves the draw to link what is left. */
export function prepareCapture() {
  if (typeof renderer.compileAsync !== 'function') return Promise.resolve();
  return (compiling ??= Promise.resolve()
    .then(() => renderer.compileAsync(scene, camera))
    .catch(() => {})
    .then(() => globalThis.__syncGate?.whenGiantLinked?.())
    .catch(() => {})
    .finally(() => { compiling = null; }));
}

const _at = new THREE.Vector3();

/** Pose the live camera (eye position + look-at) and capture. The camera is
 *  deliberately NOT restored — the callers are spectator sessions whose
 *  camera exists to be driven by requests (the screenshot: net_capture.js). */
export function captureFrom(eye, lookAt) {
  camera.position.copy(eye);
  camera.lookAt(_at.copy(lookAt));
  return captureFrame();
}
