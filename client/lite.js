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
import { announce } from './lib/ui/announce.js';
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
  announce(message, { again: 10_000 });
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

/** The one card at the door: why, a box for the answer (none without `box`), and a link. */
function doorCard({ title, why, box, answer, hint = '', link }) {
  document.getElementById('lite-door')?.remove();
  const host = document.createElement('div');
  host.id = 'lite-door';
  host.innerHTML = `
    <form class="lite-door-card">
      <div class="lite-door-title"></div>
      <div class="lite-door-why" id="lite-door-why" role="alert"></div>
      ${box ? '<input class="lite-door-box" autocomplete="off" spellcheck="false" aria-describedby="lite-door-why"><button class="lite-door-go">enter</button>' : ''}
      <div class="lite-door-hint"></div>
      ${link ? '<a class="lite-door-login"></a>' : ''}
    </form>`;
  document.body.appendChild(host);
  const at = (c) => host.querySelector(`.lite-door-${c}`), input = at('box');
  at('title').textContent = title; at('why').textContent = why; at('hint').textContent = hint;
  if (link) Object.assign(at('login'), link);
  if (input) Object.assign(input, box);
  host.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = input?.value.trim();
    if (!v) { if (box?.empty) at('why').textContent = box.empty; input?.focus(); return; }
    host.remove();
    answer(v);
  });
  (input ?? at('login'))?.focus(); input?.select();
}

let triedToken = false;
function tokenPrompt() {
  const url = loginUrl();
  doorCard({ title: 'this world needs a join token', why: triedToken ? 'that join token was refused' : 'enter the join token to come in',
    box: { type: 'password', placeholder: 'join token', ariaLabel: 'join token', empty: 'a join token is needed to come in' },
    answer: (key) => { triedToken = true; setToken(key); connect(); }, link: url && { href: url, textContent: 'or sign in' } });
}

/** The server refused the name. Someone signed in has no box: their name is their account's. */
function namePrompt({ text, hint, login }) {
  doorCard({ title: `step in \u2014 ${CONFIG.world}`, why: text, hint, answer: enterAs,
    box: !CONFIG.authed && { type: 'text', maxLength: 48, value: CONFIG.name, ariaLabel: 'name', ariaInvalid: 'true' },
    link: CONFIG.authed && { href: login ?? '', textContent: 'log in again' } });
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
