import { report } from '../base.js';

let provider = null;

export function setSynthProvider(p) {
  provider = p || null;
  return provider;
}
export const synthProvider = () => provider;

const rebuildHooks = new Set();
export const setGeneratorRebuildHook = (fn) => { rebuildHooks.add(fn); return () => rebuildHooks.delete(fn); };
export const notifySynthTrackChanged = (track) => {
  for (const fn of rebuildHooks) {
    try { fn(track); } catch (e) { report('synth track-change hook', e); }
  }
};

export async function voiceSource({ micWanted = true } = {}) {
  if (!micWanted) {
    if (provider?.available?.()) return synthStream();
    throw new Error('mic declined and no synth provider registered — nothing to publish');
  }
  try {
    const mic = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
    });
    return mic;
  } catch (e) {
    if (provider?.available?.()) return synthStream();
    throw e;
  }
}

function synthStream() {
  const p = provider;
  const track = p.start();
  const ms = new MediaStream([track]);
  ms.synthetic = true;
  if (typeof p.audibleAt === 'function') ms.audibleAt = () => p.audibleAt();
  if (typeof p.level === 'function') ms.level = () => p.level();
  return ms;
}
