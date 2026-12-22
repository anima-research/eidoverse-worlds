import { state, onWorldChange } from '../state.js';
import { applyTerrainState, applyGrassState, applySkyFolded, applyEnvironmentState, applyAssetState, applyGroundLook } from '../world.js';
import { CONFIG } from '../base.js';
import { withShaping } from '../../../shared/terrainshape.js';
import { flatHeightOf } from '../../../shared/terrainmath.js';

const NO_SKY = Object.freeze({ clouds: 'clear' });
// The construct: a world with no sky of its own AND no terrain is seen on the default ground (core.js) with no sky at
// all, as main's was in October: the scene at rest, dark behind a dark floor. A world with a terrain and no sky of its
// own keeps the plain clear day (a removed sky over hills is a clear one).
const level = (st) => !st.terrain || flatHeightOf(st.terrain) !== null;
// ?nosky=day draws that world under the plain clear day instead, so the two can be stood in side by side (undecided, 12-21)
const DAY = CONFIG.params.get('nosky') === 'day';
/** The sky a world is drawn under: its own; else none on level ground (null); else the plain clear day. */
export const skyOf = (st) => st.sky ?? (level(st) && !DAY ? null : NO_SKY);
/** Whether a world stands on the plain ground it was made on (core.js showPlainGround) instead of the tiled one: level
 *  ground, a sky drawn over it, and no tone curve stored. A new world stores its curve at its founding (authority/verbs.js),
 *  so that is what tells the two apart. The rest of `environment` doesn't: a weather change moves an old sky's exposure and
 *  fog there (authority/writes.js), and an owner may set a fog, and neither is a reason for the floor to change. */
export const plainGroundOf = (st) => level(st) && !!skyOf(st) && st.environment?.tonemapMode === undefined;

const groundArgs = (st) => { const t = withShaping(st.terrain, st.terrainFeatures, st.terrainTiles);
  return t ? (st.water ? { ...t, water: st.water } : t) : st.water ? { stageFloor: true, water: st.water } : null; };

function reconcileEnvironment() {
  const st = state.st;
  applyGroundLook(plainGroundOf(st));
  applyTerrainState(groundArgs(st));
  applyGrassState(st.grass ?? { clear: true });
  applySkyFolded(skyOf(st), st.sky?.ts);
  applyEnvironmentState(st.environment ?? null);
  for (const a of st.assets ?? []) applyAssetState(a);
}

function onWorld({ key, ts }) {
  const st = state.st;
  if (key === 'terrain' || key === 'sky' || key === 'environment') applyGroundLook(plainGroundOf(st));
  switch (key) {
    case 'terrain': case 'water': case 'terrainFeatures': case 'terrainTiles': applyTerrainState(groundArgs(st));
      if (key === 'terrain' && !st.sky) applySkyFolded(skyOf(st));   // a terrain laid or lifted changes which default sky this is
      break;
    case 'grass': applyGrassState(st.grass ?? { clear: true }); break;
    case 'sky': applySkyFolded(skyOf(st), ts ?? st.sky?.ts); break;
    case 'environment': applyEnvironmentState(st.environment ?? null); break;
    case 'assets': for (const a of st.assets ?? []) applyAssetState(a); break;
  }
}



export function initEnvironmentRealizer() {
  onWorldChange((ev) => {
    if (ev.type === 'hydrated') reconcileEnvironment();
    else if (ev.type === 'world') onWorld(ev);
  });
  return true;
}
