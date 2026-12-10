import { THREE, camera } from '../core.js';
import { remotes } from '../player/remotes.js';
import { composeFirstPerson } from '../avatar/fp_view.js';
import { captureFrame, captureFrom } from './capture.js';
import { entities } from '../world.js';
import { normalizeSnapFrame, normalizeSnapQuality } from '../../../shared/snapframe.js';
const HOLD_MS = 100, HOLD_SPARE_MS = 15_000;   // a few frames after a hold before settling: the pipeline is rebuilt on the next frame, then its shaders are counted

const _snapHead = new THREE.Vector3();
const _snapBox = new THREE.Box3();

const SETTLE_MS = 20_000, MAX_SETTLE_MS = 240_000, STEADY_CHECKS = 4, CHECK_MS = 250;
/** How long this snap may spend settling: the server's `wait`, bounded; the old fixed window without one. */
export const settleBudget = (msg) => (typeof msg?.wait === 'number' && Number.isFinite(msg.wait) && msg.wait >= 0)
  ? Math.min(msg.wait, MAX_SETTLE_MS) : SETTLE_MS;
let readiness = async () => ({ ready: true });
export const settleClock = { now: () => performance.now(), pause: (ms) => new Promise((res) => setTimeout(res, ms)) };
export function setSnapReadiness(fn) { readiness = fn; }
/** A picture's look (render/snaplook.js, set by main.js): hold(quality) → release, and info(quality) → how it was drawn. */
let look = { hold: () => () => {}, info: () => undefined };
export function setSnapLook(l) { look = l; }
function aimAt(p) {
  if (!p || !camera?.position) return false;
  const c = camera.position, moved = Math.hypot(c.x - p.x, c.y - (p.y + 2), c.z - (p.z + 3)) > 1;
  camera.position.set(p.x, p.y + 2, p.z + 3); camera.lookAt(p); camera.updateMatrixWorld();
  return moved;
}
async function settle(follow, budget = SETTLE_MS) {
  const near = remotes.get(follow)?.avatar?.root?.position;
  const moved = aimAt(near);
  let last = await readiness(follow);
  if (last.ready && !moved) return;
  const t0 = settleClock.now();
  let steady = 0;
  while (settleClock.now() - t0 < budget) {
    last = await readiness(follow);
    if (last.ready) { if (++steady >= STEADY_CHECKS) return; } else steady = 0;
    if (!near) aimAt(remotes.get(follow)?.avatar?.root?.position);
    await settleClock.pause(CHECK_MS);
  }
  const why = !last?.body ? `${follow} has not loaded yet`
    : `${last.loading} model${last.loading === 1 ? '' : 's'} still loading (${last.models} in)${last.builds ? ', the ground still building' : ''}${last.compiling ? `, ${last.compiling} shader${last.compiling === 1 ? '' : 's'} compiling` : ''}`;
  throw new Error(`the renderer is still loading this world — ${why}; try again in a few seconds`);
}

/** @returns {Promise<{dataUrl: string} | {error: string}>} */
export async function capture(msg) {
  const asked = normalizeSnapQuality(msg?.frame?.quality);
  let release = null;
  try {
    // held for this picture only; a capture that never finishes lets go by itself after its settle budget and a margin
    if (asked) { release = look.hold(asked, settleBudget(msg) + HOLD_SPARE_MS); await settleClock.pause(HOLD_MS); }
    await settle(msg.follow, settleBudget(msg));
    const r = remotes.get(msg.follow);
    if (!r?.avatar) throw new Error(`${msg.follow} not in local scene (still loading?)`);
    const root = r.avatar.root;
    const fwd = new THREE.Vector3(Math.sin(root.rotation.y), 0, Math.cos(root.rotation.y));
    const frame = normalizeSnapFrame(msg.frame);
    let dataUrl;
    if (msg.at) {
      const obj = entities.get(msg.at);
      if (obj === null || obj?.userData?.placeholder) throw new Error(`"${msg.at}" is still loading — try again in a moment`);
      if (!obj) throw new Error(`"${msg.at}" is not a placed thing in this scene`);
      _snapBox.setFromObject(obj);
      if (_snapBox.isEmpty()) _snapBox.setFromCenterAndSize(obj.getWorldPosition(new THREE.Vector3()), new THREE.Vector3(1, 1, 1));
      const center = _snapBox.getCenter(new THREE.Vector3());
      const radius = Math.max(0.3, _snapBox.getSize(new THREE.Vector3()).length() / 2);
      const from = root.position.clone().sub(center).setY(0);
      if (from.lengthSq() < 1e-6) from.set(0, 0, 1);
      from.normalize();
      const dist = radius / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * 1.1;
      const eye = center.clone().addScaledVector(from, dist).add(new THREE.Vector3(0, radius * 0.25, 0));
      dataUrl = captureFrom(eye, center);
    } else if (msg.view === 'third') {
      const dist = frame.dist ?? 3.4;
      const eye = root.position.clone().add(new THREE.Vector3(0, frame.height ?? 2.1, 0)).addScaledVector(fwd, -dist);
      dataUrl = captureFrom(eye,
        root.position.clone().add(new THREE.Vector3(0, 1.2, 0)).addScaledVector(fwd, 4 * dist / 3.4));
    } else if (msg.view === 'selfie') {
      const eye = root.position.clone().add(new THREE.Vector3(0, frame.height ?? 1.6, 0)).addScaledVector(fwd, frame.dist ?? 2.6);
      dataUrl = captureFrom(eye, root.position.clone().add(new THREE.Vector3(0, 1.25, 0)));
    } else {
      const head = r.avatar.headWorldPosition(_snapHead);
      const box = head ? null : r.avatar.visualBounds(_snapBox);
      const was = root.visible;   // a body already hidden stays hidden after the shot
      dataUrl = composeFirstPerson({
        camera,
        yaw: root.rotation.y,
        pitch: frame.pitch,
        head: head ? [head.x, head.y, head.z] : null,
        bounds: box ? { min: box.min.toArray(), max: box.max.toArray() } : null,
        name: msg.follow,
        setOwnVisible: (v) => { root.visible = v && was; },
        render: captureFrame,
      });
    }
    let render; try { render = look.info(asked, release); } catch (e) { console.warn('[snap] no note on how it was drawn:', e); }   // the picture still goes
    return { dataUrl, render };
  } catch (e) {
    return { error: e.message };
  } finally { try { release?.(); } catch (e) { console.warn('[snap] releasing the quality hold threw:', e); } }   // the picture still goes
}
