import { state, onWorldChange } from '../state.js';
import { applyTerrainState, applyGrassState, applySkyFolded, applyEnvironmentState, applyAssetState } from '../world.js';
import { withShaping } from '../../../shared/terrainshape.js';

const NO_SKY = Object.freeze({ clouds: 'clear' });

const groundArgs = (st) => { const t = withShaping(st.terrain, st.terrainFeatures, st.terrainTiles);
  return t ? (st.water ? { ...t, water: st.water } : t) : st.water ? { stageFloor: true, water: st.water } : null; };

function reconcileEnvironment() {
  const st = state.st;
  applyTerrainState(groundArgs(st));
  applyGrassState(st.grass ?? { clear: true });
  applySkyFolded(st.sky ?? NO_SKY, st.sky?.ts);
  applyEnvironmentState(st.environment ?? null);
  for (const a of st.assets ?? []) applyAssetState(a);
}

function onWorld({ key, ts }) {
  const st = state.st;
  switch (key) {
    case 'terrain': case 'water': case 'terrainFeatures': case 'terrainTiles': applyTerrainState(groundArgs(st)); break;
    case 'grass': applyGrassState(st.grass ?? { clear: true }); break;
    case 'sky': applySkyFolded(st.sky ?? NO_SKY, ts ?? st.sky?.ts); break;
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
