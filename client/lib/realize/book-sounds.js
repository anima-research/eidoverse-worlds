import { THREE, camera } from '../core.js';
import { fetchBytes } from '../assets.js';
import { audioContext, existingAudioContext } from '../audio/audioctx.js';
import { isMineMuted } from '../mediaprefs.js';
import { worldBusNode } from './sounds.js';
import { gainAt } from '../../../shared/sound.js';

const DIR = '/library/eidoverse/assets/book_sfx/', VOICES = 8, NEAR = 1.2, RADIUS = 14, FAN_SEC = 1.45;
/** Each cue's recordings, and for a cover the moment in it, in seconds, where the cover lands. */
const CUES = {
  page: { files: ['page_turn.wav', 'page_turn_alt.wav'], gain: 0.5 }, fan: { files: ['page_fan.wav', 'page_fan_alt.wav'], gain: 0.55 },
  close: { files: ['page_close.wav'], gain: 0.6, lands: 0.46 }, open: { files: ['page_open.wav'], gain: 0.5, lands: 1.44 },
};
const decoded = new Map(), _p = new THREE.Vector3(), _c = new THREE.Vector3();
let live = 0;
function bufferOf(url, ctx) {
  // a copy: decodeAudioData detaches the buffer it is given, and fetchBytes keeps its own
  if (!decoded.has(url)) decoded.set(url, fetchBytes(url).then((b) => ctx.decodeAudioData(b.slice(0))).catch((e) => { decoded.delete(url); throw e; }));
  return decoded.get(url);
}
let awake = false;
/** Gets the page's sound and the recordings ready. The browser holds the page for up to half a second as it starts its sound: done at the first cue, the
 *  first book one opened stood still in mid-air. */
export function wakeSounds() {
  if (awake) return; awake = true;
  try { const ctx = audioContext(); for (const { files } of Object.values(CUES)) for (const f of files) bufferOf(DIR + f, ctx).catch(() => {}); } catch { /* no sound here: the cues stay silent */ }
}
/** One paper sound from the book `h`: silent past its radius, when it is muted here, and before this page's first gesture. `sec`: how
 *  long the cover still travels; the recording is shifted so that its thump lands with it. */
export async function bookCue(h, kind, sec = 0) {
  if (kind === 'fan') { const now = performance.now() / 1000; if (now < (h.fanUntil ?? 0)) return; h.fanUntil = now + FAN_SEC; }
  const cue = CUES[kind], active = !!navigator.userActivation?.hasBeenActive, ctx = active ? audioContext() : existingAudioContext(), asked = performance.now();
  for (let i = 0; active && i < 8 && ctx.state === 'suspended'; i++) await new Promise((r) => { setTimeout(r, 40); });   // the first sound of a visit wakes it
  sec -= (performance.now() - asked) / 1000;
  if (ctx?.state !== 'running' || isMineMuted(h.id) || live >= VOICES) return;
  const at = h.group.getWorldPosition(_p).toArray(), gain = cue.gain * gainAt(_p.distanceTo(camera.getWorldPosition(_c)), NEAR, RADIUS); if (!(gain > 0)) return;
  live++; const start = ctx.currentTime + Math.max(0, sec - (cue.lands ?? sec)), skip = cue.lands === undefined ? 0 : Math.max(0, cue.lands - sec);
  try {
    const buffer = await bufferOf(DIR + cue.files[Math.floor(Math.random() * cue.files.length)], ctx);
    const src = ctx.createBufferSource(), amp = ctx.createGain(), pan = ctx.createPanner();
    src.buffer = buffer; amp.gain.value = gain; pan.panningModel = 'HRTF'; pan.rolloffFactor = 0;
    if (pan.positionX) { pan.positionX.value = at[0]; pan.positionY.value = at[1]; pan.positionZ.value = at[2]; } else pan.setPosition(...at);
    src.connect(amp).connect(pan).connect(worldBusNode());
    src.onended = () => { live--; src.disconnect(); amp.disconnect(); pan.disconnect(); };
    src.start(Math.max(ctx.currentTime, start), skip);
  } catch (e) { live--; console.warn(`[books] a ${kind} sound could not be played`, e); }
}
