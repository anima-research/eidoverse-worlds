// sounds — the browser realizer for the `sound` component: an audio file
// playing FROM an entity, positional, through the page's ONE AudioContext.
//
//   set {id, component: "sound", value: {src, playing?, loop?, volume?, pitch?, near?, radius?, spatial?, t0?, description?}}
//
// Graph per sound: <audio> → MediaElementSource → gain (volume) → panner (position) → world bus → limiter →
// destination. The panner follows the entity every other frame (tickSounds, registered by main.js) and the listener follows
// the camera. The meaning of the bag lives in shared/sound.js; this file only renders it.
//
// Rules:
//   1. One AudioContext (../audio/audio-ctx.js): a fresh context per sound would hit Chrome's cap in a room with six radios.
//   2. Autoplay: the browser may refuse play() until a gesture. Every sound rides the shared unlock queue
//      (../audio/audio-unlock.js), which retries all held elements on the first gesture and says so in chat.
//   3. The clock is the server's: with `t0` every client seeks to the same playhead ((serverNow - t0) × pitch, mod duration
//      when looping), so a late joiner hears the same bar as everyone else. Without it, the top of the track.
//      A pitch change that keeps t0 doesn't re-seek here, so a joiner (who seeks at the new pitch) can then drift from us.
//      serverNow() is this client's estimate of the authority's clock (../server-clock.js).
//   4. Replace (same id, new bag): same src → adjust in place (volume, loop, playing, re-seek on a new t0); new src →
//      tear down and rebuild. A sound whose entity left the scene keeps its graph but is silenced (gain 0) until the
//      entity is back.
//   5. The listener has the last word on loudness: every graph ends in one world bus whose gain is the audio panel's
//      `world volume` (voice-consent.js volumeFor('world'), live on 'audio:volume'). What you hear is authored × yours.
//   6. Silent at radius. The distance gain is shared/sound.js gainAt (BasisVR's natural curve: inverse inside, a
//      (1-t)² taper over the last 5% to exactly 0), applied on the sound's own gain node in the tick. The panner only
//      places it (HRTF direction, rolloff 0): Web Audio's `inverse` model clamps at maxDistance instead of reaching 0.
//   7. At most VOICES (32) world sounds are heard at once, the loudest by what each would be heard at; the rest are
//      paused (their playhead is found again on the shared clock when they come back).
//   8. A limiter (DynamicsCompressor, −6 dB, 20:1, 3 ms) sits between the world bus and the speakers: a clipped upload
//      can't go past full scale.
//   9. Where the bytes come from (shared/media-src.js): a store file always; a trusted host's link always, unless it is a page
//      (media-src.js tier.page: never fetched, it can't play yet); any other link ONLY if this viewer turned on
//      "allow untrusted links" (media-prefs.js); otherwise nothing is fetched. Links go with no Referer (the page's <meta name="referrer">). Every link is tried as a CORS request first (Web Audio
//      needs it; its host sees the page's Origin); a host without CORS headers plays from a plain element instead,
//      volume by the same distance curve (no HRTF, no limiter: said once in the console).
//  10. Mute for me (media-prefs.js): a muted thing's sound is gain 0, never logged.
import { THREE, camera } from '../core.js';
import { bus, CONFIG } from '../base.js';
import { entities, bags } from '../world.js';
import { audioContext, existingAudioContext } from '../audio/audio-ctx.js';
import { serverNow } from '../server-clock.js';
import { volumeWorks } from '../audio/element-volume.js';
import { playWhenAllowed } from '../audio/audio-unlock.js';
import { volumeFor } from '../audio/voice-consent.js';
import { registerHandler, commitEdit } from '../edit/inspect.js';
import { toast, flashHint } from '../ui/ui.js';
import { normalizeSound, gainAt, evenGainAt, SOUND_STORE } from '../../../shared/sound.js';
import { mediaTier, clientMayFetch, mediaUrl } from '../../../shared/media-src.js';
import { allowUntrusted, isMineMuted, toggleMineMuted, RIGHTS_WARNING } from '../media-prefs.js';

export const VOICES = 32;
const playing = new Map();
export const _playing = playing;
const blocked = new Map();
export const _blocked = blocked;

let worldBus = null, limiter = null;
function worldGain() {
  if (!worldBus) {
    const ctx = audioContext();
    worldBus = ctx.createGain();
    worldBus.gain.value = volumeFor('world');
    limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -6; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.003; limiter.release.value = 0.25;
    worldBus.connect(limiter); limiter.connect(ctx.destination);
  }
  return worldBus;
}
bus.on('audio:volume', ({ cat, value }) => { if (cat === 'world' && worldBus) worldBus.gain.value = value; });
/** The world bus every placed sound ends in; video screens join it (realize/videos.js). */
export const worldBusNode = () => worldGain();
export const _worldBus = () => worldBus;
export const _limiter = () => limiter;
export const effectiveGain = (id) => { const h = playing.get(id); if (!h) return null; return (h.plain ? (h.el.muted ? 0 : h.el.volume) : h.gain.gain.value * (worldBus?.gain.value ?? volumeFor('world'))); };
const _pos = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _up = new THREE.Vector3();
const _me = new THREE.Vector3();

function buildGraph(id, sound, { plain = false } = {}) {
  const el = new Audio();
  el.preload = 'auto';
  if (!plain) el.crossOrigin = 'anonymous';
  el.loop = sound.loop;
  el.playbackRate = sound.pitch ?? 1;
  el.preservesPitch = false;
  el.src = mediaUrl(sound.src);
  const h = { id, sound, el, plain, capped: false, want: 0 };
  if (!plain) {
    const ctx = audioContext();
    h.srcNode = ctx.createMediaElementSource(el);
    h.gain = ctx.createGain(); h.gain.gain.value = 0;
    h.panner = ctx.createPanner();
    h.panner.panningModel = 'HRTF';
    h.panner.distanceModel = 'linear'; h.panner.rolloffFactor = 0;
    h.srcNode.connect(h.gain);
    if (sound.spatial !== false) { h.gain.connect(h.panner); h.panner.connect(worldGain()); } else h.gain.connect(worldGain());
    // a link whose host sends no CORS headers can't feed Web Audio: play it from a plain element instead
    if (/^https:/i.test(sound.src)) el.addEventListener('error', () => {
      if (playing.get(id) !== h) return;
      console.warn(`[sounds] ${id}: ${mediaTier(sound.src, 'audio').host} sends no CORS headers, so it can't be positional; playing it plainly (distance volume, no panning)`);
      teardown(id); const p = buildGraph(id, h.sound, { plain: true }); if (p.sound.playing) { seekTo(p); playWhenAllowed(p.el, `sound ${id}`); }
    }, { once: true });
  } else el.muted = true;
  playing.set(id, h);
  return h;
}

function setLoudness({ id, el }, v) {
  const works = volumeWorks(), playing = !el.paused;
  if (works) el.volume = v;
  el.muted = v === 0 || works === null;
  if (playing && el.paused) playWhenAllowed(el, `sound ${id}`);   // Safari may pause an element a script unmutes
}

function teardown(id) {
  const h = playing.get(id);
  if (!h) return;
  playing.delete(id);
  h.el.__ewWantPlay = false;
  try { h.el.pause(); } catch { }
  h.el.removeAttribute('src'); try { h.el.load(); } catch { }
  try { h.srcNode?.disconnect(); h.gain?.disconnect(); h.panner?.disconnect(); } catch { }
}

/** Where the shared playhead is now (seconds), or null: a one-shot that has finished. */
export function playheadOf(sound, dur, now = serverNow()) {
  if (!sound.t0 || !Number.isFinite(dur) || dur <= 0) return 0;
  const elapsed = ((now - sound.t0) / 1000) * (sound.pitch ?? 1);
  if (sound.loop) return ((elapsed % dur) + dur) % dur;
  return elapsed >= dur ? null : Math.max(0, elapsed);
}
function seekTo(h) {
  const { el } = h;
  const apply = () => {
    const at = playheadOf(h.sound, el.duration);
    if (at === null) { h.done = true; try { el.pause(); } catch { } return; }
    h.done = false;
    try { el.currentTime = at; } catch { /* only before metadata (older engines throw), and apply waits for the duration below; no retry */ }
  };
  if (Number.isFinite(el.duration) && el.duration > 0) apply();
  else el.addEventListener('loadedmetadata', apply, { once: true });
}

function applyFrom(id, data) {
  if (data == null) { blocked.delete(id); teardown(id); return; }
  const norm = normalizeSound(data, { clip: true });
  if (!norm.ok) { console.warn(`[sounds] ${id}: ${norm.why}`); blocked.delete(id); teardown(id); return; }
  const sound = norm.sound;
  if (!clientMayFetch(sound.src, 'audio', allowUntrusted()) || norm.tier.page) {
    teardown(id);
    blocked.set(id, norm.tier.page ? 'page' : 'untrusted');
    if (norm.tier.page) console.warn(`[sounds] ${id}: ${norm.tier.host} is a page link, not a media file; this browser can't play pages yet`);
    return;
  }
  blocked.delete(id);
  let h = playing.get(id);
  if (h && h.sound.src !== sound.src) { teardown(id); h = null; }
  if (h && !h.plain && (h.sound.spatial !== false) !== (sound.spatial !== false)) { teardown(id); h = null; }
  if (!h) h = buildGraph(id, sound);
  const prev = h.sound; h.sound = sound;
  h.el.loop = sound.loop;
  h.el.playbackRate = sound.pitch ?? 1;
  if (sound.playing) {
    const root = entities.get(id);
    const far = isMineMuted(id) || (!!root && (root.getWorldPosition(_pos), camera.getWorldPosition(_me), _pos.distanceTo(_me) >= sound.radius));
    if (far) {
      h.done = false;
      h.capped = true;
      h.el.__ewWantPlay = false;
      try { h.el.pause(); } catch { }
    } else {
      if (prev.t0 !== sound.t0 || prev === sound || h.el.paused) seekTo(h);
      if (!h.capped && !h.done) playWhenAllowed(h.el, `sound ${id}`);
    }
  } else {
    h.capped = false;
    h.el.__ewWantPlay = false;
    h.el.pause();
  }
}

/** Every other frame (main.js): the distance gain (silent at radius), the VOICES loudest heard, panners follow their
 *  entities, the listener follows the camera. */
export function tickSounds() {
  const ctx = playing.size ? audioContext() : existingAudioContext();
  if (!ctx) return;
  const L = ctx.listener;
  camera.getWorldPosition(_me); camera.getWorldDirection(_fwd); _up.set(0, 1, 0).applyQuaternion(camera.quaternion);
  if (L.positionX) {
    L.positionX.value = _me.x; L.positionY.value = _me.y; L.positionZ.value = _me.z;
    L.forwardX.value = _fwd.x; L.forwardY.value = _fwd.y; L.forwardZ.value = _fwd.z;
    L.upX.value = _up.x; L.upY.value = _up.y; L.upZ.value = _up.z;
  } else { L.setPosition(_me.x, _me.y, _me.z); L.setOrientation(_fwd.x, _fwd.y, _fwd.z, _up.x, _up.y, _up.z); }
  if (!playing.size) return;
  const want = [];
  for (const h of playing.values()) {
    const root = entities.get(h.id);
    if (!root || isMineMuted(h.id) || !h.sound.playing || h.done) { h.want = 0; continue; }
    root.getWorldPosition(_pos);
    const d = _pos.distanceTo(_me), R = h.sound.radius;
    const dist = h.sound.spatial === false ? evenGainAt(d, R) : gainAt(d, h.sound.near, R);
    h.want = h.sound.volume * dist;
    if (h.panner) { const p = h.panner; if (p.positionX) { p.positionX.value = _pos.x; p.positionY.value = _pos.y; p.positionZ.value = _pos.z; } else p.setPosition(_pos.x, _pos.y, _pos.z); }
    if (h.want > 0) want.push(h);
  }
  want.sort((a, b) => b.want - a.want);
  const heard = new Set(want.slice(0, VOICES));
  for (const h of playing.values()) {
    const on = heard.has(h);
    if (h.plain) setLoudness(h, on ? Math.min(1, h.want * (worldBus?.gain.value ?? volumeFor('world'))) : 0);
    else h.gain.gain.value = on ? h.want : 0;
    if (on && h.capped) { h.capped = false; if (h.sound.playing && !h.done) { seekTo(h); if (!h.done) playWhenAllowed(h.el, `sound ${h.id}`); } }
    else if (!on && h.sound.playing && !h.done && !h.capped) { h.capped = true; h.el.__ewWantPlay = false; try { h.el.pause(); } catch { } }
  }
}

bus.on('comp', ({ id, type, data }) => { if (type === 'sound') applyFrom(id, data); });
bus.on('entity', ({ id, kind }) => { if (kind === 'remove') { blocked.delete(id); teardown(id); } });
bus.on('world-reset', () => clearSounds());
bus.on('media:trust', () => { for (const [id, c] of bags()) if (c?.sound) applyFrom(id, c.sound); });
function clearSounds() { blocked.clear(); for (const id of [...playing.keys()]) teardown(id); }

const SOUND_ACCEPT = 'audio/mpeg,audio/ogg,audio/wav,audio/webm,audio/mp4,.mp3,.ogg,.opus,.wav,.webm,.m4a';

async function uploadSound(file) {
  const q = new URLSearchParams({ as: 'audio', name: file.name });
  const r = await fetch(`/upload?${q}`, { method: 'POST', body: file, headers: CONFIG.token ? { authorization: `Bearer ${CONFIG.token}` } : {} });
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  const { path } = await r.json();
  if (typeof path !== 'string' || !path.startsWith(SOUND_STORE)) throw new Error(`upload answered with an unexpected path: ${path}`);
  return path;
}

function pickFile(accept) {
  return new Promise((resolve) => {
    const inp = Object.assign(document.createElement('input'), { type: 'file', accept });
    inp.onchange = () => resolve(inp.files?.[0] ?? null);
    inp.click();
  });
}
export async function pickSound() {
  flashHint(`🔊 ${RIGHTS_WARNING}`, 4000);
  const file = await pickFile(SOUND_ACCEPT); if (!file) return null;
  flashHint(`uploading ${file.name}…`);
  try { return await uploadSound(file); }
  catch (err) { toast(`sound upload failed — ${err.message}`, 'warn', 8000); return null; }
}
async function uploadThenSet(id) {
  const path = await pickSound(); if (!path) return;
  const r = commitEdit(id, 'sound.src', path);
  if (r.errors?.length) flashHint(`🔊 ${r.errors.join(' · ')}`, 6000);
  else flashHint(`🔊 ${path.split('/').pop()} — playing`, 3000);
}
registerHandler('sound', (id, _obj, k) => { if (k !== 'upload') return false; uploadThenSet(id); return true; });
registerHandler('sound', (id, _obj, k) => { if (k !== 'mute') return false; const m = toggleMineMuted(id); flashHint(m ? '🔇 muted for you (nobody else)' : '🔊 you hear it again', 2500); return true; });
registerHandler('comp', (id, _obj, k) => { if (k !== 'add:sound') return false; uploadThenSet(id); return true; });
