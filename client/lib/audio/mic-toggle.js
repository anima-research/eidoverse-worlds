import { micOn, toggleMic, setPttHeld, pttHeld, roomHears, muteReason, laneSynthetic } from './mic-state.js';
import { setSTT, sttAvailable } from './stt.js';
import { CONFIG } from '../base.js';
import { commandIs, keyLabel } from '../../../shared/input.js';
import { deviceLabel } from '../player/device-label.js';
import { receivingVoice, setReceiveVoice, ensureSttConsent, sttConsented,
  isHushed, setHush, pttMode } from './voice-consent.js';
import { bus } from '../base.js';
import { net } from '../net.js';
const chatMuted = () => !!net.myRights?.muted?.channels?.includes('chat');
import { register as registerAction } from '../ui/actions.js';
import { pathData } from '../ui/icons.js';

const tok = (n, fb) => (getComputedStyle((micBtn?.isConnected && micBtn) || document.documentElement).getPropertyValue(n) || fb).trim();
const INK = {
  get off()   { return tok('--dim', '#7d8f8a'); },
  get absent() { return tok('--edge-hi', 'rgb(255 255 255 / 0.32)'); },
  get on()    { return tok('--brand', '#8fe8c8'); },
  get hot()   { return tok('--attn', '#ffd66b'); },
  get slash() { return tok('--dim', '#7d8f8a'); },
};

const MIC_SVG = (on, hot, muted = false, synth = !on) => {
  const c = hot ? INK.hot : on ? INK.on : INK.off;
  const crossed = on && muted;   // a shape of its own, not only a colour: off has the slash
  const waves = hot && synth;
  return `
<svg viewBox="0 0 32 32" width="26" height="26" style="${hot ? `filter:drop-shadow(0 0 5px ${INK.hot})` : ''}">
  <g fill="none" stroke="${c}" stroke-width="2" stroke-linecap="round">
    <rect x="12" y="5" width="8" height="14" rx="4" fill="${hot ? c : 'none'}"${hot ? ' fill-opacity=".35"' : ''}/>
    <path d="M8 15 a8 8 0 0 0 16 0"/>
    <line x1="16" y1="23" x2="16" y2="27"/>
    <line x1="11" y1="27" x2="21" y2="27"/>
    ${on ? '' : `<line x1="7" y1="4" x2="25" y2="28" stroke="${INK.slash}"/>`}
    ${crossed ? '<path data-muted="1" d="M24 5 l6 6 M30 5 l-6 6"/>' : ''}
    ${waves ? '<path data-synth="1" d="M25.5 8 a5 5 0 0 1 0 7 M28.5 5.5 a8 8 0 0 1 0 12" stroke-width="1.6"/>' : ''}
  </g>
</svg>`;
};

const EAR_SVG = (on) => {
  const c = on ? INK.on : INK.off;
  const [band, cupL, cupR, slash] = pathData('headphonesOff');
  return `
<svg viewBox="0 0 24 24" width="26" height="26">
  <g fill="none" stroke="${c}" stroke-width="1.35" stroke-linecap="round">
    <path d="${band}"/>
    <path d="${cupL}"/>
    <path d="${cupR}"/>
    ${on ? '' : `<path d="${slash}" stroke="${INK.slash}"/>`}
  </g>
</svg>`;
};

// Phosphor 'visor' (MIT)
const VISOR = { regular: 'M183.05,56H72A72,72,0,0,0,.08,131.4c1.69,36.69,31.76,66.79,68.45,68.52,15.85.74,32-5.9,49.38-20.3a15.88,15.88,0,0,1,20.24,0C148.72,188.39,165,200,184,200a72,72,0,0,0,72-72.95C255.49,87.87,222.76,56,183.05,56Zm40.81,111.34A55.63,55.63,0,0,1,184,184c-13.88,0-27-9.51-35.65-16.67a31.91,31.91,0,0,0-40.65,0C93.52,179,80.94,184.49,69.28,183.94a56.36,56.36,0,0,1-53.22-53.28A56,56,0,0,1,72,72H183.05c31,0,56.55,24.79,56.95,55.25A55.66,55.66,0,0,1,223.86,167.34ZM184,96a8,8,0,0,1-8,8H80a8,8,0,0,1,0-16h96A8,8,0,0,1,184,96Z', fill: 'M183.05,56H72A72,72,0,0,0,.08,131.4c1.69,36.69,31.76,66.79,68.45,68.52,15.84.72,32-5.9,49.38-20.3a15.87,15.87,0,0,1,20.24,0C148.72,188.39,165,200,184,200a72,72,0,0,0,72-72.95C255.49,87.87,222.76,56,183.05,56ZM176,104H80a8,8,0,0,1,0-16h96a8,8,0,0,1,0,16Z' };
const XR_SVG = (on) => {
  const c = on ? INK.on : INK.off;
  return `
<svg viewBox="0 0 256 256" width="26" height="26" fill="${c}"><path d="${VISOR.regular}"/>${on ? '' : `<line x1="56" y1="32" x2="200" y2="224" stroke="${INK.slash}" stroke-width="14" stroke-linecap="round"/>`}</svg>`;
};

let micBtn = null, earBtn = null, xrBtn = null, capBadge = null;
let voiceCapExtra = 0, voiceCapLimit = 10;
let xrHook = null;
let xrAbsent = false;
export function markXrAbsent(on = true) { xrAbsent = !!on; paint(); if (on && xrBtn) { xrBtn.classList.remove('hud-blink'); void xrBtn.offsetWidth; xrBtn.classList.add('hud-blink'); } }
export function registerXrGlyph(hook) {
  xrHook = hook;
  ensure();
  applyPairVisibility(); paint(); placeMic();
  bus.emit('xr-glyph');
}
export const xrGlyphAvailable = () => !!xrHook;
export const xrLive = () => { try { return !!xrHook?.live?.(); } catch { return false; } };
export function flipXr() { xrHook?.onclick?.(); }

let micKey = null;
const keyOf = ({ on, hot, reason, synth }, tip) => `${on}|${hot}|${reason}|${synth}|${tip}`;
const glyphArgs = (on = micIsOn()) => {
  let hot = false, reason = null, synth = false;
  try { hot = roomHears(); reason = muteReason(); synth = laneSynthetic(); } catch { }
  return { on, hot, reason, synth, muted: on && !hot ? reason : null };
};
const micIsOn = () => {
  try {
    if (typeof window.__sfuMicOn === 'function') return !!window.__sfuMicOn();
    return window.relayDiag?.().micPublished ?? micOn();
  } catch { return micOn(); }
};
const SHARED = "\neveryone in this world can see if your mic and headphones are on, and if you're on a computer, a phone or in VR";
const GOLD_NOTE = '. This icon turns gold while your voice is going out to the room.';
let _indKey = null;
function announceIndicator() {
  let k;
  try { k = micIndicator().state; } catch { return; }
  if (k !== _indKey) { _indKey = k; bus.emit('mic:indicator', k); }
}
function micTip({ on, hot, reason, synth, muted }) {
  if (window.__voiceRelayAbsent && !on) return 'Voice is off on this server, so your mic can\'t go live here.';
  const deaf = on && (!receivingVoice() || isHushed());
  const captionsPost = sttConsented() && sttAvailable() && !chatMuted() && reason !== 'self';
  const whileKey = pttMode() ? ' while you hold the push-to-talk key, and just after' : '';
  const muteTail = !captionsPost ? ' — none of your voice goes out to the room'
    : ' — the room doesn\'t hear your voice, but your speech-to-text captions still post' + whileKey;
  const offTail = (voice) => !captionsPost ? 'turning the mic on won\'t reach the room'
    : `turning the mic on won't let the room hear ${voice}, but your speech-to-text captions would post${whileKey}`;
  const micKey = deviceLabel('voice:mic', 'the mic button');
  const tip = muted === 'moderator' ? 'mic on, but a moderator has muted your voice here' + muteTail
    : muted ? 'mic on, but muted' + muteTail
    : !on ? (hot ? 'mic off — your synthesized voice is going out to the room'
      : reason === 'moderator' ? 'mic off — and a moderator has muted your voice here: ' + offTail('it')
      : reason ? 'mic off, and muted — ' + offTail('your voice')
      : pttMode() ? 'mic off (click to arm push-to-talk)' : `mic off (${micKey} to talk)`)
    : synth ? (hot ? 'mic on, but no microphone is open: your synthesized voice is going out to the room'
      : `Your mic is on, but no microphone is open. A synthesized voice speaks for you instead (${keyLabel('voice:mic')} does not control it)` + GOLD_NOTE)
    : pttMode() ? (pttHeld() ? 'Push-to-talk: you are holding the key, so your mic is on. Let go of it to stop' + GOLD_NOTE
      // the key up and still gold: the release's tail (mic-gate.js), so "hold V to speak" would deny what is going out
      : hot ? 'You let go of push-to-talk, and the end of your last word is still being sent.'
      : `Push-to-talk is ready: hold ${micKey} to speak.`)
    : `Your mic is on (${micKey} turns it off)` + GOLD_NOTE;
  // not hearing the room is true beside every mic-on state (a synth stand-in and push-to-talk too), so it is added, not a branch
  return tip + (deaf ? '\nYou cannot hear the room (click the headphones to listen).' : '') + SHARED;
}
function paint() {
  announceIndicator();
  if (!micBtn) return;
  const on = micIsOn();
  const args = glyphArgs(on), { hot, synth, muted } = args;
  const tip = micTip(args);
  micKey = keyOf(args, tip);   // the poll repaints when the live state leaves what was drawn
  micBtn.innerHTML = MIC_SVG(on, hot, !!muted, synth);
  micBtn.style.opacity = on && (!receivingVoice() || isHushed()) ? '0.55' : '1';   // dimmed whenever the tooltip says you are not hearing the room
  micBtn.title = tip;
  if (xrBtn) {
    const live = xrLive();
    xrBtn.innerHTML = xrAbsent && !live ? XR_SVG(false).replace(new RegExp(INK.off.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), INK.absent) : XR_SVG(live);
    xrBtn.title = live ? 'in VR — click to leave' : xrAbsent ? 'no headset detected — put it on (or wake it) and click again' : 'enter VR';
    xrBtn.classList.toggle('hud-absent', xrAbsent && !live);
  }
  if (earBtn) {
    const consented = receivingVoice();
    const on = consented && !isHushed();
    earBtn.innerHTML = EAR_SVG(on);
    earBtn.style.opacity = '1';
    earBtn.title = !consented
      ? 'not receiving voices at all — click to allow (world sound unaffected)'
      : isHushed()
        ? 'hushed — voices still arriving, click to listen again mid-sentence'
        : voiceCapExtra > 0
          ? `hearing ${voiceCapLimit} nearest voices (+${voiceCapExtra} nearby) — click to hush (Audio panel revokes entirely)`
          : 'hearing voices — click to hush (Audio panel revokes entirely)';
    earBtn.title += SHARED;
    if (capBadge) {
      const show = on && _pinned.ear && voiceCapExtra > 0;
      capBadge.textContent = show ? `+${voiceCapExtra} nearby` : '';
      capBadge.title = show ? `Hearing the ${voiceCapLimit} nearest voices (+${voiceCapExtra} nearby)` : '';
      capBadge.style.display = show ? 'inline-block' : 'none';
    }
  }
}
setInterval(() => {
  let key = micKey;
  try { const args = glyphArgs(); key = keyOf(args, micTip(args)); } catch { }
  if (key !== micKey) paint();
  else announceIndicator();
}, 125);
// the sensitivity bar reads roomHears() on every frame while it shows: what it sees first, every indicator shows with it
bus.on('mic:hears', paint);

const PIN_LS = { mic: 'ew-mic-pinned', ear: 'ew-ear-pinned', xr: 'ew-xr-pinned' };
const _pinned = { mic: true, ear: true, xr: true };
try { for (const k of ['mic', 'ear', 'xr']) _pinned[k] = localStorage.getItem(PIN_LS[k]) !== '0'; } catch {}
export const glyphPinned = (k) => !!_pinned[k];
export function setGlyphPinned(k, v) {
  _pinned[k] = !!v;
  try { localStorage.setItem(PIN_LS[k], v ? '1' : '0'); } catch {}
  applyPairVisibility(); placeMic();
}
function applyPairVisibility() {
  if (micBtn) micBtn.style.display = _pinned.mic ? 'inline-block' : 'none';
  if (earBtn) earBtn.style.display = _pinned.ear ? 'inline-block' : 'none';
  if (xrBtn) xrBtn.style.display = (_pinned.xr && xrHook) ? 'inline-block' : 'none';
}
export const micLive = () => { try { return micIsOn(); } catch { return false; } };
export const earOn = () => { try { return receivingVoice() && !isHushed(); } catch { return false; } };
export { flipMic, flipEar };
registerAction({ id: 'voice:mic', title: 'microphone on / off', group: 'voice', key: keyLabel('voice:mic'), icon: 'mic',
  keywords: ['mic', 'mute', 'unmute', 'talk', 'speak', 'voice'], run: () => flipMic() });
registerAction({ id: 'voice:ear', title: 'hear voices on / off', group: 'voice', icon: 'headphones',
  keywords: ['ear', 'hush', 'deafen', 'headphones', 'listen', 'voice'], run: () => flipEar() });
export const xrGlyph = (size = 16) => XR_SVG(xrLive()).replace('width="26" height="26"', `width="${size}" height="${size}"`);
/** For the in-VR indicator (xr-mic-icon.js), which repaints when the key changes: one key per distinct glyph, so every
 *  input to MIC_SVG is in it. hot = your voice is going out (mic-state.js roomHears, the HUD glyph's gold); hot-off = a
 *  synth voice going out with the mic off; muted = on, but a self or moderator mute (the same glyph). ONE read of the
 *  state gives both the key and the glyph (`svg` draws from that read), so the two can't disagree. */
export const micIndicator = () => {
  const { on, hot, muted, synth } = glyphArgs();
  const state = hot ? (!on ? 'hot-off' : synth ? 'hot-synth' : 'hot') : !on ? 'off' : muted ? 'muted' : 'on';
  const svg = (size = 64) => MIC_SVG(on, hot, !!muted, synth)
    .replace('width="26" height="26"', `width="${size}" height="${size}" xmlns="http://www.w3.org/2000/svg"`);
  return { state, svg };
};
/** The two halves of that read, for the mic tests. */
export const micIndicatorState = () => micIndicator().state;
export const micIndicatorSvg = (size = 64) => micIndicator().svg(size);
/** The menus' mic icon (the ∃ menu, the VR ring): the HUD glyph's own state, gold, slash and muted cross included, at their size. */
export const micGlyph = (size = 16) => { const { on, hot, muted, synth } = glyphArgs();
  return MIC_SVG(on, hot, !!muted, synth).replace('width="26" height="26"', `width="${size}" height="${size}"`); };
/** The glyphs for a given state, in the inks they would paint now (harness: client-check MIC reads them in and out of build mode). */
export const micGlyphFor = (on, hot) => MIC_SVG(!!on, !!hot);
export const earGlyphFor = (on) => EAR_SVG(!!on);
export const earGlyph = (size = 16) => { let on = false; try { on = receivingVoice() && !isHushed(); } catch {} return EAR_SVG(on).replace('width="26" height="26"', `width="${size}" height="${size}"`); };

async function flipMic() {
  const on = await toggleMic(CONFIG.name);
  // speech-to-text is a separate consent (audio goes to the browser vendor's cloud): ask once, remember the answer
  if (on && sttAvailable()) {
    // the question can stay open while the mic goes off again: a yes still counts, but the recognizer holds its own capture
    if (await ensureSttConsent() && micIsOn()) setSTT(true);
  } else setSTT(false);
  paint();
}

function flipEar() {
  if (!receivingVoice()) { setReceiveVoice(true); setHush(false); }
  else setHush(!isHushed());
  paint();
}

function ensure() {
  const hud = document.querySelector('#menu-button');
  if (!hud || (document.contains(micBtn) && document.contains(earBtn) && document.contains(xrBtn))) return;
  micBtn = document.createElement('span');
  micBtn.id = 'micbtn'; micBtn.style.cssText = 'cursor:pointer;display:inline-block;line-height:0;position:fixed;z-index:45;';
  micBtn.onclick = flipMic;
  document.body.appendChild(micBtn);
  earBtn = document.createElement('span');
  earBtn.id = 'earbtn'; earBtn.style.cssText = 'cursor:pointer;display:inline-block;line-height:0;position:fixed;z-index:45;';
  earBtn.onclick = flipEar;
  document.body.appendChild(earBtn);
  xrBtn = document.createElement('span');
  xrBtn.id = 'xrbtn'; xrBtn.style.cssText = 'cursor:pointer;display:none;line-height:0;position:fixed;z-index:45;';
  xrBtn.onclick = flipXr;
  document.body.appendChild(xrBtn);
  capBadge = document.createElement('span');
  capBadge.id = 'voice-cap-badge';
  capBadge.style.cssText = 'display:none;position:fixed;z-index:45;pointer-events:none;white-space:nowrap;font:11px/1.2 var(--font,sans-serif);padding:2px 6px;border-radius:999px;background:var(--panel,rgba(16,20,24,0.82));color:var(--brand,#8fe8c8);border:1px solid var(--edge,rgba(255,255,255,0.16));';
  document.body.appendChild(capBadge);
  paint();
  applyPairVisibility();
  placeMic();
}
// ResizeObserver on the hud's box; the slow interval only catches what no observer sees (font swaps, zoom)
let _hudRO = null, _hudSeen = null;
function placeMic() {
  const hud = document.querySelector('#menu-button');
  if (!hud || !micBtn) return;
  const r = hud.getBoundingClientRect();
  const edge = document.getElementById('dock')?.dataset.edge || 'left';
  for (const b of [micBtn, earBtn, xrBtn]) if (b) b.dataset.edge = edge;
  const cx = Math.round(r.left + (r.width - 26) / 2);
  const cy = Math.round(r.top + (r.height - 26) / 2);
  const pos = (b, x, y) => { b.style.left = x + 'px'; b.style.top = y + 'px'; b.style.right = b.style.bottom = ''; };
  const vert = edge === 'left' || edge === 'right';
  const room = vert ? r.top : r.left;
  const vis = [ _pinned.mic && micBtn, _pinned.ear && earBtn, _pinned.xr && xrHook && xrBtn ].filter(Boolean);
  const n = vis.length;
  if (n) {
    if (room >= 42 + 32 * (n - 1)) {
      vis.forEach((b, i) => {
        const off = 34 + 32 * (n - 1 - i);
        if (vert) pos(b, cx, Math.round(r.top) - off);
        else pos(b, Math.round(r.left) - off, cy);
      });
    } else {
      vis.forEach((b, i) => {
        if (edge === 'left')       pos(b, Math.round(r.right) + 6 + 32 * i, cy);
        else if (edge === 'right') pos(b, Math.round(r.left) - 32 - 32 * (n - 1 - i), cy);
        else if (edge === 'top')   pos(b, cx, Math.round(r.bottom) + 6 + 32 * i);
        else                       pos(b, cx, Math.round(r.top) - 32 - 32 * (n - 1 - i));
      });
    }
  }
  applyPairVisibility();
  if (capBadge && earBtn) {
    const el = parseFloat(earBtn.style.left) || 0, et = parseFloat(earBtn.style.top) || 0;
    capBadge.style.left = (edge === 'right' ? Math.max(4, el - 76) : el + 32) + 'px';
    capBadge.style.top = (et + 4) + 'px';
  }
  if (hud !== _hudSeen) {
    _hudSeen = hud;
    _hudRO?.disconnect();
    _hudRO = new ResizeObserver(placeMic);
    _hudRO.observe(hud);
  }
}
addEventListener('resize', placeMic);
bus.on('dock-moved', placeMic);
setInterval(placeMic, 2000);
bus.on('audio:hush', paint);
bus.on('audio:receive', paint);
bus.on('audio:mic', paint);
bus.on('audio:mute', paint);
bus.on('audio:stt-consent', paint);
bus.on('audio:ptt', paint);
bus.on('your-rights', paint);
bus.on('audio:ptt-held', paint);
bus.on('audio:ptt-tail-end', paint);
bus.on('style', paint);
bus.on('xr:state', paint);
bus.on('sfu-cap', (m) => {
  const next = Math.max(0, Math.floor(Number(m?.extra) || 0));
  const lim = Math.max(1, Math.floor(Number(m?.cap) || 10));
  if (next === voiceCapExtra && lim === voiceCapLimit) return;
  voiceCapExtra = next; voiceCapLimit = lim;
  paint(); placeMic();
});
bus.on('rejoin-sent', () => { if (voiceCapExtra) { voiceCapExtra = 0; paint(); } });
bus.on('net', (n) => { if (!n?.joined && voiceCapExtra) { voiceCapExtra = 0; paint(); } });
bus.on('build-mode', () => requestAnimationFrame(() => { paint(); placeMic(); }));
setInterval(ensure, 1000);
ensure();

const TEXT_INPUT = /^(text|search|url|email|password|number|tel|)$/i;
const typingTarget = () => {
  const el = document.activeElement;
  if (!el) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return true;
  return el.tagName === 'INPUT' && TEXT_INPUT.test(el.type ?? '');
};
window.addEventListener('keydown', (e) => {
  if (e.repeat || typingTarget()) return;
  if (!commandIs(e, 'voice:mic') || e.shiftKey) return;
  if (pttMode()) {
    if (micIsOn()) { setPttHeld(true); paint(); }
    return;
  }
  flipMic();
});
window.addEventListener('keyup', (e) => {
  if (!commandIs(e, 'voice:mic')) return;
  setPttHeld(false);
  if (pttMode()) paint();
});
// the stuck key: keyup never arrives if focus left with the key down, and PTT would ship an open mic that says closed
window.addEventListener('blur', () => { setPttHeld(false); if (pttMode()) paint(); });
