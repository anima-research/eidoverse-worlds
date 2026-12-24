import { state, onWorldChange } from '../state.js';
import { applyTerrainState, applyGrassState, applySkyFolded, applyEnvironmentState, applyAssetState, applyGroundLook, previewLook } from '../world.js';
import { withShaping } from '../../../shared/terrain-shape.js';
import { flatHeightOf } from '../../../shared/terrain-math.js';

const level = (st) => !st.terrain || flatHeightOf(st.terrain) !== null;
/** The sky a world is drawn under: its own, or none (null: the construct, dark behind the scene at rest), hills or not. */
export const skyOf = (st) => st.sky ?? null;
/** Whether a world stands on the plain ground it was made on (core.js showPlainGround) instead of the tiled one: level ground, a
 *  sky drawn over it, and no tiles stored. A new world stores them at its founding (@world.ground, authority/verbs.js), and
 *  nothing else decides: not the tone curve, and not whatever else its `environment` holds. */
export const plainGroundOf = (st) => level(st) && !!st.sky && st.ground?.style !== 'tiles';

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

function onWorld({ key, ts, preview }) {
  const st = state.st;
  if (preview) { previewLook(key, key === 'terrain' ? groundArgs(st) : st[key]); return; }
  if (key === 'terrain' || key === 'sky' || key === 'ground') applyGroundLook(plainGroundOf(st));
  switch (key) {
    case 'terrain': case 'water': case 'terrainFeatures': case 'terrainTiles': applyTerrainState(groundArgs(st));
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
