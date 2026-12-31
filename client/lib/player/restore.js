// restore — a rejoin's remembered sample put back on my body: net.js wireNet's onRestore, wired by main.js. Pure over
// its deps, so test/client/named-pose-test.ts runs this function rather than a copy lifted out of main.js.
import { foldedIn } from '../../../shared/wing-presence.js';
import { readPosture } from '../../../shared/body-state.js';
import { standingYFromLyingRoot } from '../../../shared/presence-wire.js';

/** @param deps {{ myState, setCamYaw, setPosture, setFolded, holdHeightUntilSolid }} */
export function restoreMyBody(r, { myState, setCamYaw, setPosture, setFolded, holdHeightUntilSolid }) {
  // a remembered pose can carry null (JSON has no NaN): only finite numbers are a place; anything else is the origin
  const fin = (v, fb = 0) => (Number.isFinite(v) ? v : fb);
  holdHeightUntilSolid();   // the floor it wakes on may still be downloading (arrival-hold.js)
  myState.q = r.q; myState.locomotion = r.locomotion;
  myState.pos.set(fin(r.p[0]), fin(r.p[1]), fin(r.p[2]));
  myState.yaw = r.yaw ?? 0;
  setCamYaw(myState.yaw + Math.PI); // camera behind you, facing your way
  setPosture(readPosture(r));   // what holds the body up is read from the world again, never restored
  // Pre-sanitizer ragdoll records have a root below the floor; wake standing instead (current records arrive standing).
  if (r.clip === 'ragdoll') { myState.pos.y = standingYFromLyingRoot(fin(r.p[1]), { floor: r.floor, scale: r.scale }); return; }
  if (r.pose) myState.pose = r.pose;
  setFolded(foldedIn(r) === true);   // the named pose wings-folded (or an older record's wingsFolded)
}
