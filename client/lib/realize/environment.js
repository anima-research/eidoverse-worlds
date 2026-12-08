import { state, onWorldChange } from '../state.js';
import { applyTerrainState, applyGrassState, applySkyFolded, applyEnvironmentState, applyAssetState } from '../world.js';
import { withShaping } from '../../../shared/terrainshape.js';
import { flatHeightOf } from '../../../shared/terrainmath.js';

const NO_SKY = Object.freeze({ clouds: 'clear' });
// The construct: a world with no sky of its own AND no terrain is seen on the default ground (core.js) with no sky at
// all, as main's was in October: the scene at rest, dark behind a dark floor. A world with a terrain and no sky of its
// own keeps the plain clear day (a removed sky over hills is a clear one).
/** The sky a world is drawn under: its own; else none on level ground (null); else the plain clear day. */
export const skyOf = (st) => st.sky ?? (!st.terrain || flatHeightOf(st.terrain) !== null ? null : NO_SKY);

const groundArgs = (st) => { const t = withShaping(st.terrain, st.terrainFeatures, st.terrainTiles);
  return t ? (st.water ? { ...t, water: st.water } : t) : st.water ? { stageFloor: true, water: st.water } : null; };

function reconcileEnvironment() {
  const st = state.st;
  applyTerrainState(groundArgs(st));
  applyGrassState(st.grass ?? { clear: true });
  applySkyFolded(skyOf(st), st.sky?.ts);
  applyEnvironmentState(st.environment ?? null);
  for (const a of st.assets ?? []) applyAssetState(a);
}

function onWorld({ key, ts }) {
  const st = state.st;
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
