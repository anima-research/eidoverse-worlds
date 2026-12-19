import { THREE, renderer, scene, camera } from '../core.js';
import { renderWorld } from './render.js';

const FORMAT_MIME = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };
const _prevSize = new THREE.Vector2();

/** Render the live scene through the live camera and read the frame back
 *  as an image data URL (`png` default, or `jpeg`/`webp` when requested).
 *  Optional `{ width, height, format, quality }` resizes the drawing buffer
 *  temporarily and restores pixel ratio, canvas size, and camera aspect in `finally`.
 *  Throws on a readback under 512 bytes (or 2000 chars for PNG) so blank contexts fail loudly. */
export function captureFrame(opts = null) {
  // a handled GPU loss: the canvas still holds the LAST frame, and a readback would pass it off as now
  if (globalThis.__gpuLost?.fired) throw new Error('GPU lost: no frame to capture');
  const reqW = typeof opts?.width === 'number' && Number.isFinite(opts.width) && opts.width >= 64 ? Math.round(opts.width) : 0;
  const reqH = typeof opts?.height === 'number' && Number.isFinite(opts.height) && opts.height >= 64 ? Math.round(opts.height) : 0;
  const fmt = typeof opts?.format === 'string' && FORMAT_MIME[opts.format] ? opts.format : 'png';
  const mime = FORMAT_MIME[fmt];
  const quality = typeof opts?.quality === 'number' && opts.quality > 0 && opts.quality <= 1 ? opts.quality : (fmt === 'png' ? undefined : 0.85);

  let resized = false;
  let prevRatio = 1;
  let prevAspect = camera?.aspect;
  const presenting = Boolean(renderer?.xr?.isPresenting);
  if (!presenting && reqW && reqH && typeof renderer?.getSize === 'function' && typeof renderer?.setSize === 'function') {
    renderer.getSize(_prevSize);
    prevRatio = typeof renderer.getPixelRatio === 'function' ? renderer.getPixelRatio() : 1;
    if (_prevSize.x !== reqW || _prevSize.y !== reqH || prevRatio !== 1) {
      renderer.setPixelRatio?.(1);
      renderer.setSize(reqW, reqH, false);
      if (camera?.isPerspectiveCamera) {
        camera.aspect = reqW / reqH;
        camera.updateProjectionMatrix();
      }
      resized = true;
    }
  }
  try {
    // A deferred shader link skips its object's draw (syncgate.js), and the frame sent is the only one: so the draw
    // runs in the sync gate's one-shot scope, where every link (except a giant > 400 KB program) completes before draw.
    const gate = globalThis.__syncGate;
    if (gate?.oneShot) gate.oneShot(renderWorld); else renderWorld();
    const url = quality !== undefined ? renderer.domElement.toDataURL(mime, quality) : renderer.domElement.toDataURL(mime);
    const minLen = fmt === 'png' ? 2000 : 400;
    if (!url || url.length < minLen) throw new Error('empty frame readback');
    return url;
  } finally {
    if (resized) {
      renderer.setPixelRatio?.(prevRatio);
      renderer.setSize(_prevSize.x, _prevSize.y, false);
      if (camera?.isPerspectiveCamera && Number.isFinite(prevAspect)) {
        camera.aspect = prevAspect;
        camera.updateProjectionMatrix();
      }
    }
  }
}

/** Ceiling after which an in-flight preparation clears itself so a hung driver compile or giant link
 *  cannot wedge every subsequent capture for the life of the page (the one-shot draw proceeds instead). */
export const PREPARE_CEILING_MS = 180_000;

let compiling = null;

/** Compile what a capture would draw, off the main thread where the driver can (compileAsync), then wait for any
 *  giant (> 400 KB) links (whenGiantLinked) so the capture's draw finds its programs linked instead of deferring or
 *  blocking on them. One compile runs at a time (a concurrent capture joins the in-flight compile at the first
 *  capture's pose); a failure or ceiling expiry clears the slot and leaves the draw to link what is left. */
export function prepareCapture(maxMs = PREPARE_CEILING_MS) {
  if (typeof renderer.compileAsync !== 'function') return Promise.resolve();
  if (compiling) return compiling;
  let timer;
  const work = Promise.resolve()
    .then(() => renderer.compileAsync(scene, camera))
    .catch(() => {})
    .then(() => globalThis.__syncGate?.whenGiantLinked?.())
    .catch(() => {});
  const cap = new Promise((res) => { timer = setTimeout(res, maxMs); timer.unref?.(); });
  const p = Promise.race([work, cap]).finally(() => {
    clearTimeout(timer);
    if (compiling === p) compiling = null;
  });
  return (compiling = p);
}

const _at = new THREE.Vector3();

/** Pose the live camera (eye position + look-at) and capture. The camera is
 *  deliberately NOT restored — the callers are spectator sessions whose
 *  camera exists to be driven by requests (the screenshot: net_capture.js). */
export function captureFrom(eye, lookAt, opts = null) {
  camera.position.copy(eye);
  camera.lookAt(_at.copy(lookAt));
  return captureFrame(opts);
}
