import { THREE, renderer, scene, camera } from '../core.js';
import { renderWorld } from './render.js';

/** Render the live scene through the live camera and read the frame back
 *  as a PNG data URL. Throws on a readback under 2000 characters (a context that
 *  has not produced a frame yet answers with a blank canvas, silently); a blank
 *  canvas large enough to encode past that is not caught. */
export function captureFrame() {
  // a handled GPU loss: the canvas still holds the LAST frame, and a readback would pass it off as now
  if (globalThis.__gpuLost?.fired) throw new Error('GPU lost: no frame to capture');
  renderWorld();
  lastUniform = frameIsUniform(renderer.domElement);
  const url = renderer.domElement.toDataURL('image/png');
  if (url.length < 2000) throw new Error('empty frame readback');
  return url;
}

/** Draw the frame a capture would and read nothing back. A session that draws on demand (frame-draw.js) has drawn
 *  nothing since it loaded; this lets a snap's settle (net_capture.js) build that frame's pipelines and uploads before
 *  the frame it sends. */
export function warmFrame() {
  if (globalThis.__gpuLost?.fired) return;
  renderWorld();
}

let lastUniform = false;
/** Whether the last captured frame was one flat colour: net_capture.js draws again before it sends one. */
export const lastFrameUniform = () => lastUniform;

const PROBE = 8, FLAT = 3;
let probe = null;
const sampler = () => (probe ??= typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(PROBE, PROBE) : null);
/** An 8x8 sample of `canvas` drawn into `into`, read in the task that drew it: a frame whose every sample is within FLAT
 *  of the first, alpha included, is uniform. Without a 2D canvas to sample with, nothing is judged uniform. */
export function frameIsUniform(canvas, into = sampler()) {
  try {
    const g = into?.getContext('2d', { willReadFrequently: true });
    if (!g || !canvas) return false;
    g.clearRect(0, 0, PROBE, PROBE);
    g.drawImage(canvas, 0, 0, PROBE, PROBE);
    const d = g.getImageData(0, 0, PROBE, PROBE).data;
    for (let i = 4; i < d.length; i++) if (Math.abs(d[i] - d[i % 4]) > FLAT) return false;
    return true;
  } catch { return false; }
}

const _at = new THREE.Vector3();

/** Pose the live camera (eye position + look-at) and capture. The camera is
 *  deliberately NOT restored — the callers are spectator sessions whose
 *  camera exists to be driven by requests (the snap: net_capture.js). */
export function captureFrom(eye, lookAt) {
  camera.position.copy(eye);
  camera.lookAt(_at.copy(lookAt));
  return captureFrame();
}
