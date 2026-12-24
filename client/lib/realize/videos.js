import { THREE, camera } from '../core.js';
import { bus } from '../base.js';
import { sendJoined } from '../net.js';
import { entities, componentMapOf } from '../world.js';
import { audioContext } from '../audio/audio-ctx.js';
import { worldBusNode } from './sounds.js';
import { isMineMuted, toggleMineMuted } from '../media-prefs.js';
import { registerHandler, registerLive } from '../edit/inspect.js';
import { flashHint } from '../ui/ui.js';
import { normalizeVideo, videoGain, createSourceStates, applyStateFrame, forgetAllSourceStates, refusalRetry, OFFER_GAP_MS } from '../../../shared/video.js';

export const MAX_SCREENS = 4;
export const STALL_MS = 2_000;
export const ICE_GATHER_MS = 2_000;
/** A connection with no frame this long after its offer is retried. */
export const CONNECT_WATCHDOG_MS = 15_000;
/** A screen stalled this long reconnects. */
export const STALL_RETRY_MS = 15_000;
const BACKOFF = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];
let nextOfferAt = 0;

const screens = new Map();
export const _screens = screens;
export const _builds = [];
const revision = new Map();
const bump = (id) => { const r = (revision.get(id) ?? 0) + 1; revision.set(id, r); return r; };
const current = (id, r) => revision.get(id) === r;
let reqN = 0;

/** This viewer's playback state for a screen (probes, the inspector): {state, why} or null. */
export function playbackState(id) { const s = screens.get(id); return s ? { state: s.state, why: s.why ?? null } : null; }

const WORDS = { connecting: 'connecting…', buffering: 'buffering…', stalled: 'stalled: no new frames', error: 'not playing', blocked: 'not shown here', playing: '' };
function plateTexture(state, why) {
  const cv = document.createElement('canvas'); cv.width = 512; cv.height = 288;
  const g = cv.getContext('2d'); g.fillStyle = '#0b0d10'; g.fillRect(0, 0, cv.width, cv.height);
  g.fillStyle = state === 'error' || state === 'blocked' ? '#e8a29a' : '#c9d1d9'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = '600 34px system-ui, sans-serif'; g.fillText(WORDS[state] ?? state, cv.width / 2, cv.height / 2 - (why ? 18 : 0));
  if (why) { g.font = '22px system-ui, sans-serif'; g.fillStyle = '#8b949e';
    const w = String(why).slice(0, 96); const cut = w.length > 48 ? (w.lastIndexOf(' ', 48) > 24 ? w.lastIndexOf(' ', 48) : 48) : w.length;
    g.fillText(w.slice(0, cut).trim(), cv.width / 2, cv.height / 2 + 26); if (cut < w.length) g.fillText(w.slice(cut).trim(), cv.width / 2, cv.height / 2 + 54); }
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; return tex;
}
/** The screen: 1 × 1, stood on its lower edge; fitQuad sizes it. */
function quadOf(video) {
  const g = new THREE.Group(); g.name = 'video-quad'; g.userData.videoQuad = true;
  const M = video.lit === 'scene' ? THREE.MeshStandardMaterial : THREE.MeshBasicMaterial;
  const mat = new M(M === THREE.MeshStandardMaterial ? { roughness: 0.9, metalness: 0 } : {});
  const geo = new THREE.PlaneGeometry(1, 1); geo.translate(0, 0.5, 0);
  const front = new THREE.Mesh(geo, mat), back = new THREE.Mesh(geo, mat);
  back.rotation.y = Math.PI; front.position.z = 0.001; back.position.z = -0.001;
  g.add(front, back); g.userData.mat = mat; g.userData.dispose = () => { geo.dispose(); mat.dispose(); };
  return g;
}
const fitQuad = (s) => s.quad?.scale.set(s.video.width, s.video.width * s.aspect, 1);
const dropQuad = (s) => { if (s.quad) { s.quad.parent?.remove(s.quad); s.quad.userData.dispose(); s.quad = null; } };
function show(s) {
  const root = entities.get(s.id); if (!root) return;
  if (!s.quad) { s.quad = quadOf(s.video); fitQuad(s); root.add(s.quad); }
  const mat = s.quad.userData.mat;
  const want = s.state === 'playing' && s.tex ? s.tex : (s.plate?.userData?.key === `${s.state}|${s.why ?? ''}` ? s.plate : null) ?? (() => {
    s.plate?.dispose?.(); const t = plateTexture(s.state, s.why); t.userData.key = `${s.state}|${s.why ?? ''}`; s.plate = t; return t; })();
  if (mat.map !== want) { mat.map = want; mat.needsUpdate = true; }
}
function setState(s, state, why = null) {
  if (s.state === state && s.why === why) return;
  s.state = state; s.why = why; show(s);
  bus.emit('video:state', { id: s.id, state, why });
}

function closeConn(s, { tell = true } = {}) {
  clearTimeout(s.timer); s.timer = null;
  if (tell && s.session) { try { sendJoined({ type: 'video-close', session: s.session }); } catch { /* gone */ } }
  s.session = null; s.req = null;
  try { s.pc?.close(); } catch { /* closed */ } s.pc = null;
  if (s.audio) { try { s.audio.src.disconnect(); s.audio.gain.disconnect(); s.audio.panner.disconnect(); } catch { /* fine */ } s.audio = null; }
  if (s.el) { try { s.el.srcObject = null; s.el.remove(); } catch { /* fine */ } s.el = null; }
  s.tex?.dispose?.(); s.tex = null; s.lastFrame = 0; s.frames = 0;
}
/** The stream's sound from where the screen stands, or evenly everywhere (spatial: false). */
function wireSound(s) {
  const { gain, panner } = s.audio; gain.disconnect(); panner.disconnect();
  if (s.video.spatial !== false) { gain.connect(panner); panner.connect(worldBusNode()); } else gain.connect(worldBusNode());
}
async function connect(s, rev) {
  if (typeof RTCPeerConnection !== 'function') { setState(s, 'blocked', 'this browser has no WebRTC'); return; }
  closeConn(s, { tell: true }); setState(s, 'connecting');
  const pc = new RTCPeerConnection({}); s.pc = pc;
  pc.addTransceiver('video', { direction: 'recvonly' }); pc.addTransceiver('audio', { direction: 'recvonly' });
  // rendered 1×1 and invisible, not display:none: a video element the page doesn't render may decode at a throttled rate
  const el = document.createElement('video'); el.muted = true; el.playsInline = true; el.autoplay = true;
  el.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;';
  document.body.appendChild(el); s.el = el;
  const stream = new MediaStream();
  pc.ontrack = (ev) => {
    if (!current(s.id, rev) || s.pc !== pc) return;
    stream.addTrack(ev.track); el.srcObject = stream;
    if (s.state === 'connecting') setState(s, 'buffering');
    if (ev.track.kind === 'audio' && !s.audio) {
      // Chrome only feeds a remote WebRTC stream to Web Audio while a media element holds it: the muted <video> does
      const ctx = audioContext(); const src = ctx.createMediaStreamSource(stream); const gain = ctx.createGain(); gain.gain.value = 0;
      const panner = ctx.createPanner(); panner.panningModel = 'HRTF'; panner.distanceModel = 'linear'; panner.rolloffFactor = 0;
      src.connect(gain); s.audio = { src, gain, panner }; wireSound(s);
    }
    if (ev.track.kind === 'video') { el.play().catch(() => {}); watchFrames(s, el, rev); }
  };
  pc.onconnectionstatechange = () => {
    if (!current(s.id, rev) || s.pc !== pc) return;
    if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') retry(s, rev, `the connection ${pc.connectionState === 'failed' ? 'failed' : 'dropped'}`);
  };
  s.timer = setTimeout(() => { if (current(s.id, rev) && s.pc === pc && !s.req) retry(s, rev, 'the offer could not be made'); }, CONNECT_WATCHDOG_MS);
  try { const offer = await pc.createOffer(); await pc.setLocalDescription(offer); }
  catch { if (current(s.id, rev) && s.pc === pc) retry(s, rev, 'the offer could not be made'); return; }
  await new Promise((res) => { if (pc.iceGatheringState === 'complete') return res(); const t = setTimeout(res, ICE_GATHER_MS); pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); res(); } }); });
  if (!current(s.id, rev) || s.pc !== pc) { try { pc.close(); } catch { /* fine */ } return; }
  clearTimeout(s.timer); s.timer = null;
  while (performance.now() < nextOfferAt) {
    await new Promise((res) => setTimeout(res, nextOfferAt - performance.now()));
    if (!current(s.id, rev) || s.pc !== pc) { try { pc.close(); } catch { /* fine */ } return; }
  }
  nextOfferAt = performance.now() + OFFER_GAP_MS + 50;
  s.req = `v${++reqN}`;
  if (!sendJoined({ type: 'video-offer', id: s.id, sdp: pc.localDescription.sdp, req: s.req })) { retry(s, rev, 'not connected to the world'); return; }
  clearTimeout(s.timer);
  s.timer = setTimeout(() => { if (current(s.id, rev) && s.pc === pc && !s.frames) retry(s, rev, 'no picture arrived'); }, CONNECT_WATCHDOG_MS);
}
function retry(s, rev, why, after) {
  if (!current(s.id, rev)) return;
  (s.retries ??= []).push({ at: Math.round(performance.now()), why }); if (s.retries.length > 50) s.retries.shift();
  closeConn(s, { tell: true }); setState(s, 'error', why);
  const wait = after ?? BACKOFF[Math.min(s.attempt, BACKOFF.length - 1)]; if (after === undefined) s.attempt++;
  s.timer = setTimeout(() => { if (current(s.id, rev)) void connect(s, rev); }, wait);
}
function afterRefusal(s, rev, code, why, retryAfterMs) {
  const kind = refusalRetry(code);
  if (kind === 'later') return retry(s, rev, why);
  if (kind === 'after') return retry(s, rev, why, Math.min(Math.max(Number(retryAfterMs) || OFFER_GAP_MS, 0), 30_000));
  closeConn(s, { tell: false });
  if (kind === 'source') { s.waitingSource = true; setState(s, 'error', why); }
  else { s.terminal = true; setState(s, code === 'spectator' ? 'blocked' : 'error', why); }
  reconsider();
}
const holdsSlot = (x) => x.state !== 'blocked' && !x.terminal && !x.waitingSource && !x.unplaced;
function reconsider() {
  for (const s of [...screens.values()].filter((x) => x.capBlocked).sort((a, b) => a.blockedAt - b.blockedAt)) {
    if ([...screens.values()].filter(holdsSlot).length >= MAX_SCREENS) return;
    if (s.capBlocked && entities.get(s.id)) { s.capBlocked = false; setState(s, 'connecting'); void connect(s, revision.get(s.id)); }
  }
}
function watchFrames(s, el, rev) {
  // requestVideoFrameCallback can re-present a held frame: only a mediaTime that moves on is a new one
  let lastMedia = -1;
  const seen = (mediaTime) => { if (!current(s.id, rev) || s.el !== el) return false;
    if (!(mediaTime > lastMedia)) return true;
    lastMedia = mediaTime; s.lastFrame = performance.now(); s.attempt = 0; s.frames = (s.frames ?? 0) + 1;
    if (s.timer) { clearTimeout(s.timer); s.timer = null; }
    if (el.videoWidth && el.videoHeight) { const a = el.videoHeight / el.videoWidth; if (Math.abs(a - s.aspect) > 1e-3) { s.aspect = a; fitQuad(s); } }
    if (!s.tex) { s.tex = new THREE.VideoTexture(el); s.tex.colorSpace = THREE.SRGBColorSpace; }
    if (s.state !== 'playing') setState(s, 'playing'); else show(s); return true; };
  if (typeof el.requestVideoFrameCallback === 'function') { const f = (_now, meta) => { if (seen(meta?.mediaTime ?? el.currentTime)) el.requestVideoFrameCallback(f); }; el.requestVideoFrameCallback(f); }
  else { const poll = () => { if (!current(s.id, rev) || s.el !== el) return; if (el.currentTime > 0) seen(el.currentTime); setTimeout(poll, 100); }; poll(); }
}

bus.on('video-answer', async (m) => {
  const s = [...screens.values()].find((x) => x.req && m.req === x.req && m.id === x.id && x.pc);
  if (!s) { if (typeof m.session === 'string') { try { sendJoined({ type: 'video-close', session: m.session }); } catch { /* gone */ } } return; }
  const rev = revision.get(s.id); s.session = m.session;
  try { await s.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp }); } catch (e) { retry(s, rev, 'the answer was not usable'); }
});
bus.on('video-error', (m) => {
  for (const s of screens.values()) if (s.req && m.req === s.req) afterRefusal(s, revision.get(s.id), m.code, m.why, m.retryAfterMs);
});
bus.on('video-closed', (m) => {
  for (const s of screens.values()) if (s.session && m.session === s.session) { s.session = null; afterRefusal(s, revision.get(s.id), m.code, m.why); }
});
const sourceStates = createSourceStates();
bus.on('video-state', (m) => {
  applyStateFrame(m, Date.now(), sourceStates);
  const back = new Set(Array.isArray(m.admitted) ? m.admitted : []);
  for (const s of screens.values()) if (s.waitingSource && back.has(s.video.source) && entities.get(s.id)) {
    s.waitingSource = false; s.attempt = 0;
    if ([...screens.values()].filter((x) => x !== s && holdsSlot(x)).length >= MAX_SCREENS) { s.capBlocked = true; s.blockedAt = performance.now(); setState(s, 'blocked', `at most ${MAX_SCREENS} screens at once`); continue; }
    void connect(s, revision.get(s.id));
  }
});

function takeDown(id) {
  const s = screens.get(id); if (!s) return;
  screens.delete(id); closeConn(s, { tell: true });
  dropQuad(s);
  s.plate?.dispose?.();
  queueMicrotask(reconsider);
}
function applyFrom(id, data, { fresh = false, why = 'comp' } = {}) {
  const n = data == null ? null : normalizeVideo(data, { clip: true });
  const prev = screens.get(id);
  if (!fresh && prev && n?.ok && prev.video.source === n.video.source) {   // the same stream goes on playing: only another source is dialled
    const was = prev.video; prev.video = n.video;
    if (was.lit !== n.video.lit) { dropQuad(prev); show(prev); } else fitQuad(prev);
    if (was.spatial !== n.video.spatial && prev.audio) wireSound(prev);
    return;
  }
  const rev = bump(id);
  _builds.push({ id, why: n == null ? `${why}: down` : why, at: Math.round(performance.now()) }); if (_builds.length > 200) _builds.shift();
  takeDown(id);
  if (n == null) return;
  const s = { id, video: n.ok ? n.video : { width: 4, lit: 'self' }, state: 'connecting', why: null, aspect: 9 / 16, attempt: 0 };
  screens.set(id, s);
  if (!n.ok) { s.terminal = true; setState(s, 'error', n.why); return; }
  const live = [...screens.values()].filter((x) => x !== s && holdsSlot(x)).length;
  if (live >= MAX_SCREENS) { s.capBlocked = true; s.blockedAt = performance.now(); setState(s, 'blocked', `at most ${MAX_SCREENS} screens at once`); return; }
  show(s);
  if (entities.get(id)) void connect(s, rev); else s.unplaced = true;
}
export function clearVideos() { for (const id of [...screens.keys()]) { bump(id); takeDown(id); } }

/** Per frame: the stall check, the distance gain and the panners. */
const _pos = new THREE.Vector3(), _me = new THREE.Vector3();
export function tickVideos() {
  if (!screens.size) return;
  camera.getWorldPosition(_me); const now = performance.now();
  for (const s of screens.values()) {
    if (s.state === 'playing' && now - s.lastFrame > STALL_MS) setState(s, 'stalled');
    else if (s.state === 'stalled' && now - s.lastFrame > STALL_RETRY_MS) retry(s, revision.get(s.id), 'no new frames');
    const root = entities.get(s.id);
    if (!s.quad && root) show(s);
    if (!s.audio) continue;
    if (!root || isMineMuted(s.id)) { s.audio.gain.gain.value = 0; continue; }
    root.getWorldPosition(_pos);
    s.audio.gain.gain.value = s.state === 'playing' || s.state === 'stalled' ? videoGain(s.video, _pos.distanceTo(_me)) : 0;
    const p = s.audio.panner; if (p.positionX) { p.positionX.value = _pos.x; p.positionY.value = _pos.y; p.positionZ.value = _pos.z; } else p.setPosition(_pos.x, _pos.y, _pos.z);
  }
}

bus.on('comp', ({ id, type, data }) => { if (type === 'video') applyFrom(id, data); });
bus.on('entity', ({ id, kind }) => {
  if (kind === 'remove' || kind === 'demote') { if (screens.has(id)) { bump(id); takeDown(id); } }
  else if (kind === 'spawn') { const c = componentMapOf(id); if (c?.video) applyFrom(id, c.video, { fresh: true, why: 'spawn' }); }
});
bus.on('world-reset', () => { clearVideos(); forgetAllSourceStates(sourceStates); });

registerLive((id) => { const s = screens.get(id); return { videoStates: sourceStates, ...(s ? { videoState: s.why ? `${s.state}: ${s.why}` : s.state } : {}) }; });
registerHandler('video', (id, _obj, k) => { if (k !== 'mute') return false; const m = toggleMineMuted(id); flashHint(m ? '🔇 muted for you (nobody else)' : '🔊 you hear it again', 2500); return true; });
