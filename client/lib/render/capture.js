import { THREE, renderer, scene, camera } from '../core.js';
import { renderWorld } from './render.js';
import { armShadowCache } from './shadow-cache.js';
import { settleExposure, drawStill } from './post.js';
import { settleMirrors } from './mirrors.js';
import { showUnmade } from './shader-prewarm.js';

const FORMAT_MIME = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };
const _prevSize = new THREE.Vector2();
let _scaleCanvas = null;

/** Render the live scene through the live camera and read the frame back
 *  as an image data URL (`png` default, or `jpeg`/`webp` when requested).
 *  Optional `{ width, height, format, quality }` (quality: JPEG/WebP compression, 0–1, not a quality tier) sets camera aspect and either
 *  downscales via a 2D canvas (avoiding WebGPU swapchain teardown on macOS Metal)
 *  or temporarily resizes the drawing buffer when upscaling above the live buffer.
 *  Throws on a readback under 400 chars (or 2000 chars for PNG) so blank contexts fail loudly. */
export function captureFrame(opts = null) {
  // a handled GPU loss: the canvas still holds the LAST frame, and a readback would pass it off as now
  if (globalThis.__gpuLost?.fired) throw new Error('GPU lost: no frame to capture');
  const reqW = typeof opts?.width === 'number' && Number.isFinite(opts.width) && opts.width >= 64 ? Math.round(opts.width) : 0;
  const reqH = typeof opts?.height === 'number' && Number.isFinite(opts.height) && opts.height >= 64 ? Math.round(opts.height) : 0;
  const fmt = typeof opts?.format === 'string' && FORMAT_MIME[opts.format] ? opts.format : 'png';
  const mime = FORMAT_MIME[fmt];
  const quality = typeof opts?.quality === 'number' && opts.quality > 0 && opts.quality <= 1 ? opts.quality : (fmt === 'png' ? undefined : 0.85);

  const domEl = renderer?.domElement;
  const curBufW = domEl?.width ?? 0;
  const curBufH = domEl?.height ?? 0;
  const presenting = Boolean(renderer?.xr?.isPresenting);
  const wantCustom = !presenting && reqW > 0 && reqH > 0 && (curBufW !== reqW || curBufH !== reqH);
  // Downscale via a 2D canvas whenever the live drawing buffer already covers reqW×reqH,
  // avoiding WebGPU/Metal swapchain re-creation on macOS Retina displays.
  const canBlit = wantCustom && curBufW >= reqW && curBufH >= reqH && typeof document !== 'undefined' && typeof document.createElement === 'function';
  let resized = false;
  let aspectChanged = false;
  let prevRatio = 1;
  let prevAspect = camera?.aspect;
  if (wantCustom && camera?.isPerspectiveCamera) {
    const nextAspect = reqW / reqH;
    if (Math.abs((camera.aspect ?? 0) - nextAspect) > 1e-4) {
      camera.aspect = nextAspect;
      camera.updateProjectionMatrix();
      aspectChanged = true;
    }
  }
  if (wantCustom && !canBlit && typeof renderer?.getSize === 'function' && typeof renderer?.setSize === 'function') {
    renderer.getSize(_prevSize);
    prevRatio = typeof renderer.getPixelRatio === 'function' ? renderer.getPixelRatio() : 1;
    if (_prevSize.x !== reqW || _prevSize.y !== reqH || prevRatio !== 1) {
      renderer.setPixelRatio?.(1);
      renderer.setSize(reqW, reqH, false);
      resized = true;
    }
  }
  try {
    armShadowCache(performance.now());   // a map dirtied since the last frame is redrawn for this pose (shadow-cache SN1)
    showUnmade(); settleExposure();   // a still takes its converged exposure at once, never a frame of an eye still adapting (post.js)
    // A deferred shader link skips its object's draw (sync-gate.js), and the frame sent is the only one: so the draw
    // runs in the sync gate's one-shot scope, where every link (except a giant > 400 KB program) completes before draw.
    // Under TAA the still is its draws averaged (post.js drawStill), every one of them in that scope.
    const gate = globalThis.__syncGate, still = () => drawStill(() => { settleMirrors(); renderWorld(); });
    if (gate?.oneShot) gate.oneShot(still); else still();
    let targetEl = domEl;
    if (canBlit && domEl) {
      _scaleCanvas ??= document.createElement('canvas');
      if (_scaleCanvas.width !== reqW) _scaleCanvas.width = reqW;
      if (_scaleCanvas.height !== reqH) _scaleCanvas.height = reqH;
      const ctx = _scaleCanvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, reqW, reqH);
        ctx.drawImage(domEl, 0, 0, curBufW, curBufH, 0, 0, reqW, reqH);
        targetEl = _scaleCanvas;
      }
    }
    const url = quality !== undefined ? targetEl.toDataURL(mime, quality) : targetEl.toDataURL(mime);
    const minLen = fmt === 'png' ? 2000 : 400;
    if (!url || url.length < minLen) throw new Error('empty frame readback');
    return url;
  } finally {
    if (resized) {
      renderer.setPixelRatio?.(prevRatio);
      renderer.setSize(_prevSize.x, _prevSize.y, false);
    }
    if (aspectChanged && camera?.isPerspectiveCamera && Number.isFinite(prevAspect)) {
      camera.aspect = prevAspect;
      camera.updateProjectionMatrix();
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
 *  camera exists to be driven by requests (the screenshot: net-capture.js). */
export function captureFrom(eye, lookAt, opts = null) {
  camera.position.copy(eye);
  camera.lookAt(_at.copy(lookAt));
  return captureFrame(opts);
}
