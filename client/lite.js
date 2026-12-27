import { say } from './lib/net.js';
import { chooseClient } from './lib/ui/lite-choice.js';
import { CONFIG, bus, report, setToken } from './lib/base.js';
import { makeFrame } from './lib/ui/windows.js';
import { initChat, logChat } from './lib/ui/chat.js';
import {
  net, connect, initIdentity, wireNet, sendTyping, sendPoseExact,
  loginUrl, enterAs,
} from './lib/net.js';
import { initBoot, markPhase, finishBoot } from './lib/boot.js';
import * as participants from './lib/ui/participants-lite.js';
import { initLiteActions } from './lib/ui/action-bar-lite.js';
import { initCauses } from './lib/realize/live-chat.js';
import { initRecentChat } from './lib/realize/recent-chat.js';

globalThis.__ewEngineUp = true;

const WHY = globalThis.__ewLiteWhy ?? 'url';
const WHY_TEXT = {
  default: 'lite client \u2014 chat, the action bar, and who\u2019s here',
};

/** The way into the 3D world: the person's choice, saved, the address left clean (lite-choice.js says why). */
export function tryFullWorld() { chooseClient(false); }

let restored = null;

const rememberedBody = () => restored ?? { p: [0, 0, 0], yaw: 0 };

function playOnce(name) {
  if (!sendPoseExact({ ...rememberedBody(), anim: name })) {
    toast('not connected - action not sent', 'warn');
  }
}

function people() {
  const list = [{ id: CONFIG.name, me: true, dist: null, presence: 'present' }];
  for (const r of participants.remotes.values()) {
    list.push({ id: r.id, me: false, declares: r.declares ?? null, presence: r.presence ?? 'present', stalled: !!r.stalled, dist: null });
  }
  return list;
}

function toast(message, kind = 'info', ttl = 5000) {
  const host = document.getElementById('toasts') ?? document.body;
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.textContent = message;
  host.appendChild(t);
  setTimeout(() => t.remove(), ttl);
}


const TAP = globalThis.matchMedia?.('(pointer: coarse)').matches ? 'Tap' : 'Click';
const BANNER_TEXT = {
  phone: `You're on a phone, so you're in the lite client: chat, the action bar and who's here. ${TAP} the \u2203 Eidoverse logo (top left) to load the full 3D world.`,
  crash: `This world didn't finish loading on this device last time, so you're in the lite client: chat, the action bar and who's here. ${TAP} the \u2203 Eidoverse logo (top left) to load the full 3D world.`,
  'no-gpu': "This browser has no 3D support, so you're in the lite client: chat, the action bar and who's here.",
  'gpu-failed': `3D couldn't start this time, so you're in the lite client: chat, the action bar and who's here. ${TAP} the \u2203 Eidoverse logo (top left) to try 3D again.`,
  saved: `You chose the lite client on this device: chat, the action bar and who's here. ${TAP} the \u2203 Eidoverse logo (top left) to load the full 3D world.`,
  url: `This link opens the lite client: chat, the action bar and who's here. ${TAP} the \u2203 Eidoverse logo (top left) to load the full 3D world.`,
};
const NO_WAY_IN = new Set(['no-gpu']);
export function liteLayout() {
  if (typeof document === 'undefined') return;
  const bar = document.getElementById('lite-action-host');
  const card = document.getElementById('lite-banner');
  const below = card ? card.getBoundingClientRect().bottom + 8 : (bar?.getBoundingClientRect().bottom ?? 0);
  document.documentElement.style.setProperty('--lite-top', `${Math.round(below)}px`);
}

export function liteBanner(why) {
  const text = BANNER_TEXT[why];
  if (!text || document.getElementById('lite-banner')) return null;
  const card = document.createElement('div');
  card.id = 'lite-banner';
  card.className = 'panel capnotice';
  card.setAttribute('role', 'status');
  const item = document.createElement('div');
  item.className = 'cn-item';
  item.innerHTML = '<b></b><p></p><div class="cn-btns"><button type="button" class="cn-ok">got it</button></div>';
  item.querySelector('b').textContent = 'Lite client';
  item.querySelector('p').textContent = text;
  let ro = null;
  item.querySelector('.cn-ok').addEventListener('click', () => { ro?.disconnect(); card.remove(); liteLayout(); });
  card.appendChild(item);
  document.body.appendChild(card);
  const host = document.getElementById('lite-action-host');
  const place = () => { card.style.top = `${Math.round((host?.getBoundingClientRect().bottom ?? 0) + 8)}px`; liteLayout(); };
  place();
  if (host && globalThis.ResizeObserver) (ro = new ResizeObserver(place)).observe(host);
  return card;
}

function tokenPrompt() {
  let host = document.getElementById('lite-token');
  if (host) { host.querySelector('.lite-token-msg').textContent = 'that join token was refused'; return; }

  host = document.createElement('div');
  host.id = 'lite-token';
  host.innerHTML = `
    <div class="lite-token-card">
      <div class="lite-token-title">this world needs a join token</div>
      <div class="lite-token-msg">enter the join token to come in</div>
      <input class="lite-token-key" type="password" autocomplete="off" spellcheck="false"
             placeholder="join token" aria-label="join token">
      <button class="lite-token-go" type="button">enter</button>
    </div>`;
  document.body.appendChild(host);

  const input = host.querySelector('.lite-token-key');
  const msg = host.querySelector('.lite-token-msg');
  const submit = () => {
    const key = input.value.trim();
    if (!key) { msg.textContent = 'a join token is needed to come in'; return; }
    setToken(key);
    msg.textContent = 'trying that token\u2026';
    host.remove();
    connect();
  };
  host.querySelector('.lite-token-go').addEventListener('click', submit);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });

  const url = loginUrl?.();
  if (url) {
    const a = document.createElement('a');
    a.className = 'lite-token-login';
    a.href = url;
    a.textContent = 'or sign in';
    host.querySelector('.lite-token-card').appendChild(a);
  }
  input.focus();
}

/** The server refused the name: why, and a box for another (someone signed in has a link to log in again: their name is their account's). */
function namePrompt({ text, hint, login }) {
  document.getElementById('lite-name')?.remove();
  const host = document.createElement('div');
  host.id = 'lite-name';
  host.className = 'lite-door';
  host.innerHTML = `
    <form class="lite-token-card">
      <div class="lite-token-title"></div>
      <div class="lite-name-why" id="lite-name-why" role="alert"></div>
      ${CONFIG.authed ? '' : `<input class="lite-token-key" type="text" maxlength="48" autocomplete="off" spellcheck="false" aria-label="name" aria-describedby="lite-name-why" aria-invalid="true">
      <button class="lite-token-go" type="submit">enter</button>`}
      <div class="lite-token-msg"></div>
    </form>`;
  host.querySelector('.lite-token-title').textContent = `step in \u2014 ${CONFIG.world}`;
  host.querySelector('.lite-token-msg').textContent = hint;
  if (login) {
    const a = document.createElement('a');
    a.className = 'lite-token-login'; a.href = login; a.textContent = 'log in again';
    host.querySelector('.lite-token-card').appendChild(a);
  }
  document.body.appendChild(host);
  host.querySelector('.lite-name-why').textContent = text;
  const input = host.querySelector('input');
  host.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = input?.value.trim();
    if (!name) { input?.focus(); return; }
    host.remove();
    enterAs(name);
  });
  if (input) { input.value = CONFIG.name; input.focus(); input.select(); } else host.querySelector('a')?.focus();
}

async function main() {
  document.documentElement.classList.add('lite');
  bus.on('bad-key', tokenPrompt);
  bus.on('bad-name', namePrompt);

  initBoot({ world: CONFIG.world, name: CONFIG.name });
  markPhase('engine', 1);
  markPhase('body', 1);

  wireNet({
    participants,
    toast,
    myAvatarPath: () => globalThis.__ewWantAvatar ?? 'claude',
    me: () => null,
    myState: null,
    onRestore: (r) => { restored = r; },
  });

  await initIdentity();

  initChat({
    send: (text) => say(text),
    typing: (to) => sendTyping(to),
    people,
  });
  initCauses();
  initRecentChat();

  const actionHost = document.createElement('div');
  actionHost.id = 'lite-action-host';
  document.body.appendChild(actionHost);
  initLiteActions(actionHost, playOnce);
  const mark = document.getElementById('menu-button');
  if (mark) {
    actionHost.prepend(mark);
    if (NO_WAY_IN.has(WHY)) { mark.disabled = true; mark.title = 'eidoverse'; }
    else { mark.title = 'load the full 3D world'; mark.setAttribute('aria-label', 'load the full 3D world'); mark.addEventListener('click', tryFullWorld); }
  }
  liteLayout();
  if (globalThis.ResizeObserver) new ResizeObserver(liteLayout).observe(actionHost);
  addEventListener('resize', liteLayout);
  globalThis.__ewTryFullWorld = tryFullWorld;

  if (!liteBanner(WHY)) logChat('', WHY_TEXT[WHY] ?? WHY_TEXT.default, 'sys');

  markPhase('connect', 1);
  await connect();
  markPhase('world', 1);
  finishBoot('lite');
  bus.emit('roster');
}

main().catch((e) => {
  report?.('lite boot', e);
  toast(`lite boot failed: ${e.message}`, 'err');
});
