import { THREE } from './core.js';
import { surfaceUnder } from './colliders.js';
import { heightAt } from './terrain.js';
import { ROOT_BELOW_FLOOR, standingYFromLyingRoot, floorStillUnder, standingYWithoutAvatar } from '../../shared/presence-wire.js';
export { standingYFromLyingRoot, floorStillUnder, standingYWithoutAvatar };

const _hips = new THREE.Vector3();
const ABOVE_HIPS = 0.1;

/** The floor height a lying body stands up onto, at its root's x/z. */
export function floorUnderLyingBody(me, terrainAt = heightAt) {
  const r = me.root.position;
  const h = me.vrm?.humanoid;
  const hips = h?.getRawBoneNode?.('hips') ?? h?.getNormalizedBoneNode?.('hips');
  const top = hips ? hips.getWorldPosition(_hips).y : r.y + ROOT_BELOW_FLOOR * bodyScale(me.userScale);
  return surfaceUnder(r.x, r.z, terrainAt, top + ABOVE_HIPS).y;
}

const bodyScale = (s) => (Number.isFinite(s) && s > 0 ? s : 1);
