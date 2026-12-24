import { THREE } from '../core.js';

const _iv = new THREE.Vector3();

const IMPULSE_CAP = 8;

export class BodyEngineBase {
  constructor(avatar) {
    this.avatar = avatar;
    this.done = false;
    this.settled = false;
    this.supported = false;
    this.pose = null;
    this.finalPose = null;
    this.settledFor = 0;
    this.elapsed = 0;
    this.maxV = Infinity;
    this.p = {};
  }

/** True while any pin holds this body (engines create `pins` lazily or at build). */
  get pinned() { return (this.pins?.size ?? 0) > 0; }

/** Shove a body whose sim is still running, via the engine's _topple. Restarts both the settle clock and the
 *  deadline, so a late shove gets the full window and can't be captured mid-air.
 *  @param v THREE.Vector3, m/s. */
  impulse(v) {
    if (this.done) return;
    _iv.copy(v);
    if (_iv.lengthSq() > IMPULSE_CAP * IMPULSE_CAP) _iv.setLength(IMPULSE_CAP);
    this._topple(_iv);
    this.settledFor = 0;
    this.elapsed = 0;
  }

  _settleTick(dt, quiet, cancel = !quiet) {
    this.elapsed += dt;
    if (this.pinned) { this.settledFor = 0; this.elapsed = 0; return; }
    if (quiet) this.settledFor += dt;
    else if (cancel) this.settledFor = 0;
  }

  _measureHipsLocal(restHipsWorld) {
    const root = this.avatar.root;
    if (!restHipsWorld || !root) { this.hipsLocalX = 0; this.hipsLocalZ = 0; return; }
    const dx = restHipsWorld.x - root.position.x, dz = restHipsWorld.z - root.position.z;
    const yaw = root.rotation?.y ?? 0;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    this.hipsLocalX = dx * c - dz * s;
    this.hipsLocalZ = dx * s + dz * c;
  }

  _followRoot() {
    const hips = this.p.hips;
    if (!hips) return;
    const root = this.avatar.root.position;
    const yaw = this.avatar.root.rotation?.y ?? 0;
    const lx = this.hipsLocalX ?? 0, lz = this.hipsLocalZ ?? 0;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    root.x = hips.x - (lx * c + lz * s);
    root.z = hips.z - (-lx * s + lz * c);
    const y = hips.y - this.hipsOffset;
    if ((this.pinned || this.floating) && y > this.rootStartY) this.rootStartY = y;
    root.y = Math.min(this.rootStartY, y);
  }
}
