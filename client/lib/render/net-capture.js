import { THREE, camera } from '../core.js';
import { remotes } from '../player/remotes.js';
import { composeFirstPerson, poseFirstPersonCamera } from '../avatar/fp-view.js';
import { captureFrame, captureFrom } from './capture.js';
import { entities } from '../world.js';
import { normalizeShotFrame, normalizeShotQuality } from '../../../shared/shot-frame.js';
const HOLD_MS = 100, HOLD_SPARE_MS = 15_000;   // a few frames after a hold before settling: the pipeline is rebuilt on the next frame, then its shaders are counted

const _shotHead = new THREE.Vector3();
const _shotBox = new THREE.Box3();

const SETTLE_MS = 20_000, MAX_SETTLE_MS = 240_000, STEADY_CHECKS = 4, CHECK_MS = 250;
/** How long this screenshot may spend settling: the server's `wait`, bounded; the old fixed window without one. */
export const settleBudget = (msg) => (typeof msg?.wait === 'number' && Number.isFinite(msg.wait) && msg.wait >= 0)
  ? Math.min(msg.wait, MAX_SETTLE_MS) : SETTLE_MS;
let readiness = async () => ({ ready: true });
let prepare = null;
export const settleClock = { now: () => performance.now(), pause: (ms) => new Promise((res) => setTimeout(res, ms)) };
export function setScreenshotReadiness(fn) { readiness = fn; }
export function setScreenshotPrepare(fn) { prepare = fn; }
/** A picture's look (render/screenshot-quality.js, set by main.js): hold(quality) → release, and info(quality) → how it was drawn. */
let look = { hold: () => () => {}, info: () => undefined };
export function setScreenshotLook(l) { look = l; }
function poseCamera(eye, lookAt) {
  if (!camera?.position) return;
  camera.position.copy(eye); camera.lookAt(lookAt); camera.updateMatrixWorld?.();
}
async function waitPrepare(remaining) {
  if (!prepare) return;
  let done = false;
  const p = Promise.resolve(prepare()).then(() => { done = true; }, () => { done = true; });
  if (remaining > 0) await Promise.race([p, settleClock.pause(remaining)]);
  if (!done) throw new Error('the renderer is still loading this world — shaders still compiling; try again in a few seconds');
}
async function posePrepareCapture(eye, lookAt, remaining, capOpts) {
  poseCamera(eye, lookAt);
  await waitPrepare(remaining());
  const r0 = settleClock.now();
  const dataUrl = captureFrom(eye, lookAt, capOpts);
  return { dataUrl, renderMs: Math.max(1, Math.ceil(settleClock.now() - r0)) };
}
let lastFramed = null;
function aimAt(follow, p, isAt = false) {
  if (!p || !camera?.position) return false;
  const c = camera.position;
  // Already aimed at this body (either camera already sits at its aim point, or we just framed this same body
  // at essentially the same position)? Skip redundant 4-tick LOD settle on consecutive first-person/stream frames,
  // while still aiming and settling on initial capture, body switch, `at` shots, or movement > 2 m.
  const nearAim = Math.hypot(c.x - p.x, c.y - (p.y + 2), c.z - (p.z + 3)) <= 1;
  const sameTarget = !isAt && lastFramed !== null && lastFramed.follow === follow
    && Math.hypot(lastFramed.x - p.x, lastFramed.y - p.y, lastFramed.z - p.z) <= 2;
  const moved = !nearAim && !sameTarget;
  if (moved) {
    camera.position.set(p.x, p.y + 2, p.z + 3); camera.lookAt(p); camera.updateMatrixWorld();
  }
  return moved;
}
async function settle(follow, budget = SETTLE_MS, isAt = false) {
  const near = remotes.get(follow)?.avatar?.root?.position;
  const moved = aimAt(follow, near, isAt);
  let last = await readiness(follow);
  if (last.ready && !moved) return;
  const t0 = settleClock.now();
  let steady = 0;
  while (settleClock.now() - t0 < budget) {
    last = await readiness(follow);
    if (last.ready) { if (++steady >= STEADY_CHECKS) return; } else steady = 0;
    if (!near) aimAt(follow, remotes.get(follow)?.avatar?.root?.position, isAt);
    await settleClock.pause(CHECK_MS);
  }
  const why = !last?.body ? `${follow} has not loaded yet`
    : `${last.loading} model${last.loading === 1 ? '' : 's'} still loading (${last.models} in)${last.builds ? ', the ground still building' : ''}${last.compiling ? `, ${last.compiling} shader${last.compiling === 1 ? '' : 's'} compiling` : ''}`;
  throw new Error(`the renderer is still loading this world — ${why}; try again in a few seconds`);
}

/** @returns {Promise<{dataUrl: string, renderMs: number, render?: object} | {error: string}>} */
export async function capture(msg) {
  const asked = normalizeShotQuality(msg?.frame?.quality);
  let release = null;
  try {
    const budget = settleBudget(msg), t0 = settleClock.now();
    // held for this picture only; a capture that never finishes lets go by itself after its settle budget and a margin
    if (asked) release = look.hold(asked, budget + HOLD_SPARE_MS);
    const remaining = () => Math.max(0, budget - (settleClock.now() - t0));
    // the pause gives the frame loop time to rebuild, at most a fifth of a short budget; a renderer that draws on demand (the one with a `prepare`) runs no frames, so it has none
    if (asked && !prepare) await settleClock.pause(Math.min(HOLD_MS, remaining() / 5));
    await settle(msg.follow, remaining(), Boolean(msg.at));
    const r = remotes.get(msg.follow);
    if (!r?.avatar) throw new Error(`${msg.follow} not in local scene (still loading?)`);
    const root = r.avatar.root;
    const fwd = new THREE.Vector3(Math.sin(root.rotation.y), 0, Math.cos(root.rotation.y));
    const frame = normalizeShotFrame(msg.frame);
    const capOpts = (msg.width || msg.height || msg.format)
      ? { width: msg.width, height: msg.height, format: msg.format }
      : null;
    let dataUrl, renderMs = 0;
    if (msg.at) {
      const obj = entities.get(msg.at);
      if (obj === null || obj?.userData?.placeholder) throw new Error(`"${msg.at}" is still loading — try again in a moment`);
      if (!obj) throw new Error(`"${msg.at}" is not a placed thing in this scene`);
      _shotBox.setFromObject(obj);
      if (_shotBox.isEmpty()) _shotBox.setFromCenterAndSize(obj.getWorldPosition(new THREE.Vector3()), new THREE.Vector3(1, 1, 1));
      const center = _shotBox.getCenter(new THREE.Vector3());
      const radius = Math.max(0.3, _shotBox.getSize(new THREE.Vector3()).length() / 2);
      const from = root.position.clone().sub(center).setY(0);
      if (from.lengthSq() < 1e-6) from.set(0, 0, 1);
      from.normalize();
      const dist = radius / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * 1.1;
      const eye = center.clone().addScaledVector(from, dist).add(new THREE.Vector3(0, radius * 0.25, 0));
      ({ dataUrl, renderMs } = await posePrepareCapture(eye, center, remaining, capOpts));
    } else if (msg.view === 'third') {
      const dist = frame.dist ?? 3.4;
      const eye = root.position.clone().add(new THREE.Vector3(0, frame.height ?? 2.1, 0)).addScaledVector(fwd, -dist);
      const look = root.position.clone().add(new THREE.Vector3(0, 1.2, 0)).addScaledVector(fwd, 4 * dist / 3.4);
      ({ dataUrl, renderMs } = await posePrepareCapture(eye, look, remaining, capOpts));
    } else if (msg.view === 'selfie') {
      const eye = root.position.clone().add(new THREE.Vector3(0, frame.height ?? 1.6, 0)).addScaledVector(fwd, frame.dist ?? 2.6);
      const look = root.position.clone().add(new THREE.Vector3(0, 1.25, 0));
      ({ dataUrl, renderMs } = await posePrepareCapture(eye, look, remaining, capOpts));
    } else {
      const head = r.avatar.headWorldPosition(_shotHead);
      const box = head ? null : r.avatar.visualBounds(_shotBox);
      const was = root.visible;   // a body already hidden stays hidden after the shot
      const fp = {
        yaw: root.rotation.y, pitch: frame.pitch,
        bounds: box ? { min: box.min.toArray(), max: box.max.toArray() } : null,
        name: msg.follow,
      };
      if (prepare && camera?.position) {
        poseFirstPersonCamera(camera, { ...fp, head: head ? [head.x, head.y, head.z] : null });
        await waitPrepare(remaining());
      }
      const r0 = settleClock.now();
      dataUrl = composeFirstPerson({
        camera, ...fp,
        head: head ? [head.x, head.y, head.z] : null,
        setOwnVisible: (v) => { root.visible = v && was; },
        render: () => captureFrame(capOpts),
      });
      renderMs = Math.max(1, Math.ceil(settleClock.now() - r0));
    }
    let render; try { render = look.info(asked, release); } catch (e) { console.warn('[screenshot] no note on how it was drawn:', e); }   // the picture still goes
    lastFramed = msg.at ? null : { follow: msg.follow, x: root.position.x, y: root.position.y, z: root.position.z };
    return { dataUrl, renderMs, render };
  } catch (e) {
    return { error: e.message };
  } finally { try { release?.(); } catch (e) { console.warn('[screenshot] releasing the quality hold threw:', e); } }   // the picture still goes
}
