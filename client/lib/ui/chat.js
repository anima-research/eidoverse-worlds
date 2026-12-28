import { CONFIG, bus, colorFor, assignColors } from '../base.js';
import { mentionRx, mentionPattern } from './mention-rx.js';
import { shortcodesFor, typeShortcode } from './shortcodes.js';
import { lastWhy } from '../debug-log.js';
import { initAttention, mountAttentionControls } from './attention.js';
import { makeFrame } from './windows.js';
import { fsvg } from './icons.js';
import { requestHistory } from '../net.js';
import { COMMANDS, resolveCommand } from './commands/registry.js';
import { register as registerAction } from './actions.js';
import { escapeHtml as esc } from './markup.js';
import { announce } from './announce.js';
import { focusWorld } from './keys-focus.js';
import { versionReady } from '../version.js';
import { inEarshot } from '../earshot.js';
import { presenceMark, presenceLabel } from '../../../shared/presence-wire.js';
import { declaredLabel } from '../../../shared/declares.js';
import { chatLogStore } from './chat-log-store.js';
import { isHidden, isMuted, idFor, setHidden, hiddenPeople, blockNamed } from '../hidden.js';

const MAX_LINES = 400;
const HISTORY = 'ew-chat-history';

let frame = null;
let logEl = null;
let jumpEl = null;
let inputEl = null;
let onSend = null;
const recent = [];
export const recentChat = () => recent.slice();
let onTyping = () => {};
let getPeople = () => [];
let personUi = null;

let filter = 'all';
let unread = 0, unreadMentions = 0;
let lastAuthor = null, lastAt = 0, lastLineEl = null;
const sentHistory = [];
let historyIdx = -1;

export function mentionsMe(text) {
  return mentionRx(CONFIG.name, atOnly).test(String(text ?? ''));
}

const MD_RX = /(\*\*([^*\n]+)\*\*)|(`([^`\n]+)`)|((?<![\w*])\*([^*\n]+)\*(?![\w*]))|((?<!\w)_([^_\n]+)_(?!\w))/g;
function inline(run) {
  if (!chatMd) return document.createTextNode(run);
  const frag = document.createDocumentFragment();
  let i = 0;
  for (const m of run.matchAll(MD_RX)) {
    if (m.index > i) frag.append(document.createTextNode(run.slice(i, m.index)));
    const el = document.createElement(m[1] ? 'b' : m[3] ? 'code' : 'i');
    el.textContent = m[2] ?? m[4] ?? m[6] ?? m[8];
    frag.append(el);
    i = m.index + m[0].length;
  }
  if (i < run.length) frag.append(document.createTextNode(run.slice(i)));
  return frag;
}
export const moderatorHeader = (world) => `From a moderator of world ‹${world}›, not from Eidoverse`;
function renderBody(text, names, { links = true } = {}) {
  const frag = document.createDocumentFragment();
  const pattern = mentionPattern(names, { links });
  let i = 0;
  for (const m of String(text).matchAll(pattern)) {
    if (m.index > i) frag.append(inline(text.slice(i, m.index)));
    if (m[1]) {
      let url = m[1];
      const trail = /[)\]}>.,;:!?'"»]+$/.exec(url)?.[0] ?? '';
      if (trail) url = url.slice(0, -trail.length);
      const a = document.createElement('a');
      a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
      a.textContent = url;
      a.className = 'lnk';
      frag.append(a);
      if (trail) frag.append(document.createTextNode(trail));
    } else if (atOnly && m[2].toLowerCase() === CONFIG.name.toLowerCase()) {
      frag.append(document.createTextNode(m[2]));
    } else {
      const s = document.createElement('span');
      const bare = m[2].replace(/^@/, '');
      const isMe = bare.toLowerCase() === CONFIG.name.toLowerCase();
      s.className = isMe ? 'mention me' : 'mention';
      if (!isMe) s.style.color = colorFor(bare);
      s.textContent = m[2];
      frag.append(s);
    }
    i = m.index + m[0].length;
  }
  if (i < String(text).length) frag.append(inline(String(text).slice(i)));
  return frag;
}

let pageCursor = null;
let loadingOlder = false;
let noMoreHistory = false;
let serverExhausted = false;
let serverFloored = false;
let endMarker = null;
let trimmedThrough = -1;
const MAX_SKIP_PAGES = 25;

// Client-held personal transcript (#546, Model A): keyed by (worldId, actorId).
let localStore = chatLogStore;
let localScope = null;
let localCursor = Infinity;
let localExhausted = true;
let localShownAny = false;
let localSavedCount = 0;
let localGen = 0;
let localHydratePromise = Promise.resolve();
let localWritePromise = Promise.resolve();

/** Test seam for injecting an in-memory chat log store (chat-log-store.js createMemoryChatLogStore). */
export function setLocalChatStore(store) {
  localStore = store ?? chatLogStore;
  localScope = null;
  localCursor = Infinity;
  localExhausted = true;
  localShownAny = false;
  localSavedCount = 0;
  localGen++;
  localHydratePromise = Promise.resolve();
  localWritePromise = Promise.resolve();
}

/** Resolves once any in-flight local transcript hydration and queued appends/purges finish (deterministic test seam). */
export function waitForLocalChat() { return Promise.all([localHydratePromise, localWritePromise]); }

/** Scrub redacted says from the active DOM and local IndexedDB/memory store (#546). */
export function purgeLocalSays(worldId, seqs) {
  if (!worldId || !Array.isArray(seqs) || !seqs.length) return;
  const drop = new Set(seqs.filter((s) => typeof s === 'number' && Number.isSafeInteger(s) && s >= 0));
  if (!drop.size) return;
  if (localScope?.worldId === worldId && logEl) {
    for (const s of drop) renderedSeqs.delete(s);
    for (const row of [...logEl.children]) {
      const rSeqs = seqsOf(row);
      if (rSeqs.some((s) => drop.has(s))) row.remove();
    }
  }
  localWritePromise = localWritePromise
    .then(() => localStore.purgeSeqs?.(worldId, [...drop]))
    .catch(() => {});
}
bus.on('redacted-says', ({ worldId, seqs } = {}) => purgeLocalSays(worldId, seqs));

function persistLocalSay(who, text, meta) {
  if (!localScope || !who || who === '*') return;
  const seq = meta?.seq;
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) return;
  const { worldId, actorId } = localScope;
  const entry = {
    seq,
    ts: typeof meta.ts === 'number' && Number.isFinite(meta.ts) ? meta.ts : Date.now(),
    actor: who,
    text: String(text ?? ''),
    ...(typeof meta.lang === 'string' && meta.lang ? { lang: meta.lang } : {}),
    ...(meta.spoken === true && Number.isSafeInteger(meta.utt) && meta.utt >= 0
      ? { spoken: true, utt: meta.utt, ...(typeof meta.t0 === 'number' && Number.isFinite(meta.t0) ? { t0: meta.t0 } : {}) } : {}),
  };
  localWritePromise = localWritePromise
    .then(() => localStore.append(worldId, actorId, entry))
    .catch(() => {});
}

function resetChatScope(nextScope) {
  if (localScope !== null && logEl) {
    logEl.innerHTML = '';
    renderedSeqs.clear();
    trimmedThrough = -1;
    pageCursor = null;
    noMoreHistory = false;
    serverExhausted = false;
    serverFloored = false;
    endMarker?.remove();
    endMarker = null;
    lastAuthor = null;
    lastAt = 0;
    lastLineEl = null;
    recent.length = 0;
  }
  localScope = nextScope;
  localCursor = Infinity;
  localExhausted = !nextScope;
  localShownAny = false;
  localSavedCount = 0;
  localGen++;
  localHydratePromise = Promise.resolve();
}

function restartWalk(cursor) {
  if (pageCursor !== null && (cursor === null || cursor > pageCursor)) pageCursor = cursor;
  noMoreHistory = false;
  serverExhausted = false;
  if (localScope && (cursor === null || localExhausted || (typeof cursor === 'number' && cursor >= localCursor))) {
    localExhausted = false;
    localCursor = Infinity;
  }
  endMarker?.remove();
  endMarker = null;
}

function trimLog() {
  while (logEl.children.length > MAX_LINES) {
    const row = logEl.firstElementChild;
    if (row === endMarker) restartWalk(pageCursor);
    for (const seq of seqsOf(row)) {
      renderedSeqs.delete(seq);
      if (seq > trimmedThrough) trimmedThrough = seq;
      const passedServer = pageCursor === null ? noMoreHistory : seq >= pageCursor;   // null + ended: only after /clear took the end marker (G4-049)
      const passedLocal = !!localScope && (localCursor === Infinity ? localExhausted : seq >= localCursor);
      if (passedServer || passedLocal) restartWalk(null);
    }
    row.remove();
  }
}

function seqsOf(row) {
  if (row.dataset.seqs) return row.dataset.seqs.split(',').map(Number);
  return row.dataset.seq !== undefined ? [+row.dataset.seq] : [];
}

function insertHistorical(who, text, ts, seq, meta = null) {
  renderedSeqs.add(seq);
  const line = buildLine(who, text, { ts, historical: true, ...(typeof meta?.lang === 'string' && meta.lang ? { lang: meta.lang } : {}) });
  line.dataset.seq = String(seq);
  line.dataset.author = who;
  line.dataset.tsn = String(ts ?? 0);
  if (meta?.spoken === true && Number.isSafeInteger(meta.utt) && meta.utt >= 0) {
    line.dataset.utt = String(meta.utt);
  }
  let prev = null;
  for (const c of logEl.children) {
    if (c.dataset.seq !== undefined && +c.dataset.seq < seq) prev = c;
  }
  if (prev) prev.after(line); else logEl.prepend(line);
  let below = line.nextElementSibling;
  while (below && below.dataset.kind === 'system') below = below.nextElementSibling;
  if (below && below.dataset.author !== who) below.classList.remove('cont');
}

function pinView() {
  const top = logEl.getBoundingClientRect().top;
  let anchor = null;
  for (const c of logEl.children) {
    const r = c.getBoundingClientRect();
    if (r.height && r.bottom > top) { anchor = c; break; }
  }
  if (!anchor) return () => {};
  const was = anchor.getBoundingClientRect().top;
  return () => {
    if (anchor.isConnected) logEl.scrollTop += anchor.getBoundingClientRect().top - was;
  };
}

function insertPage(entries, { persist = false } = {}) {
  const list = entries ?? [];
  // Only persist resync-gap says (not bulk readChat history pulls, so revoking readChat never leaves cached pre-visit lines).
  if (persist) {
    for (const e of list) {
      if (typeof e?.seq === 'number' && Number.isSafeInteger(e.seq) && e.seq >= 0) {
        persistLocalSay(e.actor, e.args?.text ?? '', { ...(e.args ?? {}), seq: e.seq, ts: e.ts });
      }
    }
  }
  const fresh = list.filter((e) => typeof e.seq === 'number' && !renderedSeqs.has(e.seq) && !isHidden(e.by ?? e.actor));
  if (!fresh.length) return 0;
  const following = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 48;
  const restore = pinView();
  for (const e of fresh) insertHistorical(e.actor, e.args?.text ?? '', e.ts, e.seq, e.args);
  restore();
  if (following) logEl.scrollTop = logEl.scrollHeight;
  return fresh.length;
}

/** A reconnect hands over a NEW arrival window, trimmed the same fair way, so lines said while the socket was down can
 *  be missing near the bottom. net.js calls this as a re-join's snapshot lands, with the last seq the old socket
 *  delivered; what came after is fetched newest first, up to MAX_SKIP_PAGES pages of 40, and slotted in. A catch-up
 *  that stops short (the cap, a failed page) restarts the backward walk no lower than where it stopped, so scrolling
 *  up reaches the rest. A first join has no hole to fill. */
export async function resyncChatAfter(seq) {
  if (!logEl || !renderedSeqs.size || typeof seq !== 'number' || seq < 0) return;
  const gen = localGen;
  let before = null;
  for (let page = 0; page < MAX_SKIP_PAGES; page++) {
    let r;
    try {
      r = await requestHistory({
        after: seq, ...(before !== null ? { before } : {}), limit: 40, verbs: ['say'],
      });
    } catch {
      if (gen === localGen) restartWalk(before);
      return;
    }
    if (gen !== localGen || !logEl) return;
    if (!r.entries?.length) return;
    insertPage(r.entries);
    if (r.entries.length < 40) return;
    before = typeof r.oldestSeq === 'number' ? r.oldestSeq : r.entries[0].seq;
  }
  if (gen === localGen) restartWalk(before);
}

/** Tell an arrival that what they are looking at is a window, not the room's whole memory, and roughly how small.
 *  `total` is what this reader can page back to; `floored`: speech from before they arrived isn't readable (arrival-only),
 *  so with nothing readable the note says so, and never promises scrollback the history read would refuse. */
const FLOORED_NOTE = 'Earlier speech, from before you arrived, isn\'t shown.';
const FLOORED_LOCAL_NOTE = 'Earlier speech from before your visits or while away isn\'t shown.';

async function hydrateLocalChat(worldId, actorId, gen, { floored = false, serverTotal = null } = {}) {
  if (!logEl) return;
  await localWritePromise;
  if (gen !== localGen || !logEl) return;
  let page;
  try {
    page = await localStore.readPage(worldId, actorId, { before: Infinity, limit: 40 });
  } catch {
    return;
  }
  if (gen !== localGen || !logEl) return;
  if (page?.error) return;
  const entries = page?.entries ?? [];
  if (!entries.length) {
    localExhausted = true;
    return;
  }
  const added = insertPage(entries);
  localCursor = Math.min(localCursor, entries[0].seq);
  localExhausted = !page.hasMore;
  if (added > 0) {
    localShownAny = true;
    localSavedCount += added;
  }
  if (added > 0 && floored && (serverTotal === 0 || serverTotal == null)) {
    logEl.querySelectorAll('.hist-note').forEach((n) => n.remove());
    const line = document.createElement('div');
    line.className = 'line sys hist-note';
    line.dataset.localNote = '1';
    line.textContent = page.hasMore
      ? `showing ${localSavedCount} saved messages from your earlier visits. Scroll up for earlier (speech from while away isn't shown).`
      : FLOORED_LOCAL_NOTE;
    if (endMarker && endMarker.isConnected) endMarker.after(line); else logEl.prepend(line);
  }
}

export function noteHistoryContext({ total = null, shown = 0, spanMs = null, floored = false, rejoin = false, worldId = undefined, actorId = undefined } = {}) {
  if (!logEl) return;
  let scopeChanged = false;
  if (worldId !== undefined || actorId !== undefined) {
    const next = (typeof worldId === 'string' && worldId && typeof actorId === 'string' && actorId)
      ? { worldId, actorId } : null;
    scopeChanged = (localScope?.worldId ?? null) !== (next?.worldId ?? null)
      || (localScope?.actorId ?? null) !== (next?.actorId ?? null);
    if (scopeChanged) resetChatScope(next);
    if (localScope && (!rejoin || scopeChanged || renderedSeqs.size === 0)) {
      const gen = ++localGen;
      localHydratePromise = hydrateLocalChat(localScope.worldId, localScope.actorId, gen, { floored, serverTotal: total });
    }
  }
  const sameVisitRejoin = rejoin && !scopeChanged;
  // On a WS reconnect the server resets arrivedSeq, so a floored client's new snapshot arrives with total=0, shown=0
  // while lines from this visit are already sitting in logEl; don't prepend "before you arrived" above them,
  // and clear any stale "Scroll up for earlier." note if readChat was revoked while disconnected.
  if (sameVisitRejoin && renderedSeqs.size > 0 && floored && total === 0 && shown === 0) {
    for (const n of logEl.querySelectorAll('.hist-note')) {
      if (n.textContent !== FLOORED_NOTE && n.textContent !== FLOORED_LOCAL_NOTE && n.dataset.localNote !== '1') n.remove();
    }
    return;
  }
  const visibleShown = sameVisitRejoin && renderedSeqs.size > 0 ? Math.max(shown, renderedSeqs.size) : shown;
  logEl.querySelectorAll('.hist-note').forEach((n) => n.remove());
  const known = typeof total === 'number' && total > 0;
  if (known && total <= visibleShown) return;
  if (total === 0 && !floored) return;
  const line = document.createElement('div');
  line.className = 'line sys hist-note';
  const span = spanMs != null && spanMs < 120000 && visibleShown > 1
    ? ` — the last ${Math.max(1, Math.round(spanMs / 1000))}s of talking`
    : '';
  line.textContent = known
    ? `showing ${visibleShown} of ${total.toLocaleString()} messages${span}. Scroll up for earlier.`
    : floored ? FLOORED_NOTE
    : 'scroll up for earlier messages';
  logEl.prepend(line);
}

async function loadOlder() {
  if (loadingOlder || noMoreHistory || !logEl) return;
  loadingOlder = true;
  await localHydratePromise;
  if (noMoreHistory || !logEl) { loadingOlder = false; return; }
  const gen = localGen;
  const marker = document.createElement('div');
  marker.className = 'line sys';
  marker.textContent = '… loading earlier messages';
  logEl.prepend(marker);
  try {
    let added = 0;
    for (let page = 0; !added && !serverExhausted && page < MAX_SKIP_PAGES; page++) {
      const from = pageCursor;
      const r = await requestHistory({
        ...(from !== null ? { before: from } : {}),
        limit: 40, verbs: ['say'],
      });
      if (gen !== localGen || !logEl) { marker.remove(); return; }
      const entries = r.entries ?? [];
      if (pageCursor === from) {
        if (entries.length) pageCursor = typeof r.oldestSeq === 'number' ? r.oldestSeq : entries[0].seq;
        if (!entries.length || !r.hasMore) { serverExhausted = true; serverFloored = r.floored === true; }
      }
      marker.remove();
      added = insertPage(entries);
      if (!added && !serverExhausted) logEl.prepend(marker);
    }
    if (!added && serverExhausted && localScope && !localExhausted) {
      const { worldId, actorId } = localScope;
      for (let page = 0; !added && !localExhausted && page < MAX_SKIP_PAGES; page++) {
        const fromLocal = localCursor;
        const lp = await localStore.readPage(worldId, actorId, { before: fromLocal, limit: 40 });
        if (gen !== localGen || !logEl) { marker.remove(); return; }
        if (lp?.error) { marker.remove(); return; }
        const entries = lp?.entries ?? [];
        if (localCursor === fromLocal) {
          if (entries.length) localCursor = Math.min(localCursor, entries[0].seq);
          if (!entries.length || !lp.hasMore) localExhausted = true;
        }
        marker.remove();
        added = insertPage(entries);
        if (added > 0) localShownAny = true;
        if (!added && !localExhausted) logEl.prepend(marker);
      }
    }
    marker.remove();
    if (gen === localGen && serverExhausted && (!localScope || localExhausted)) {
      noMoreHistory = true;
      endMarker = document.createElement('div');
      endMarker.className = 'line sys';
      endMarker.textContent = serverFloored
        ? (localShownAny ? '— earlier local transcript ends here. Speech from before your visits or while away isn\'t shown. —' : '— this is where you arrived. Earlier speech isn\'t shown. —')
        : '— the beginning of this world —';
      logEl.prepend(endMarker);
    }
  } catch {
    marker.remove();
  } finally { loadingOlder = false; }
}

const pad2 = (n) => String(n).padStart(2, '0');

const renderedSeqs = new Set();

/** Say a new line aloud: not my own, not a blocked person's, not what was said before I came (`replay`). */
function sayLine(who, text, meta) {
  if (meta.replay || who === CONFIG.name || isHidden(who)) return;
  announce(who && who !== '*' ? `${who}: ${text}` : text, { sure: mentionsMe(text) || meta.answer === true });
}

/** meta.replay: said before I came. meta.answer: the reply to something I asked, said however busy it is. */
export function logChat(who, text, kind = '', meta = {}) {
  if (typeof meta.seq === 'number' && meta.seq >= 0) {
    if (renderedSeqs.has(meta.seq) || meta.seq <= trimmedThrough) return;
    renderedSeqs.add(meta.seq);
    persistLocalSay(who, text, meta);
  }
  sayLine(who, text, meta);
  recent.push({ who, text: String(text).slice(0, 140), kind });
  if (recent.length > 12) recent.shift();
  bus.emit('xr:repaint');
  if (meta.spoken && meta.utt != null && lastLineEl?.isConnected &&
      lastLineEl.dataset.author === who && lastLineEl.dataset.utt === String(meta.utt)) {
    const body = lastLineEl.querySelector('.body');
    if (body) {
      if (typeof meta.seq === 'number' && meta.seq >= 0) {
        lastLineEl.dataset.seqs = [...seqsOf(lastLineEl), meta.seq].join(',');
      }
      const wasAtBottom = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 48;
      body.append(' ', renderBody(text, namesForHighlight()));
      lastAt = meta.ts ?? Date.now();   // the server ts, as buildLine compares (G2-043)
      const newlyPinged =
        lastLineEl.dataset.kind !== 'mention' && mentionsMe(text);
      if (newlyPinged) { lastLineEl.classList.add('ping'); lastLineEl.dataset.kind = 'mention'; }
      account(lastLineEl, { who, text, merged: true, newlyPinged, wasAtBottom });
      return;
    }
  }
  const line = buildLine(who, text, { kind, ...meta });
  if (typeof meta.seq === 'number' && meta.seq >= 0) line.dataset.seq = String(meta.seq);
  line.dataset.author = who;
  line.dataset.tsn = String(meta.ts ?? Date.now());
  if (meta.spoken && meta.utt != null) line.dataset.utt = String(meta.utt);
  lastLineEl = line;

  const wasAtBottom = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 48;
  // Causal placement: a spoken utterance is an interval; its record arrives when the voice stops, but it began
  // earlier. A spoken say carrying t0 (air-start) slots in front of lines that arrived after its speech began.
  // Display only (server order stays arrival-truth); t0 is honoured only inside the spoken protocol and a bounded
  // window, since an old or foreign server might not clamp it.
  const ts = meta.ts ?? Date.now();
  const t0ok = meta.spoken && Number.isFinite(meta.t0) &&
    meta.t0 <= ts && meta.t0 >= ts - 300_000;
  let anchor = null;
  if (t0ok) {
    let c = logEl.lastElementChild;
    while (c && +(c.dataset.tsn ?? 0) > meta.t0) { anchor = c; c = c.previousElementSibling; }
  }
  if (anchor) {
    logEl.insertBefore(line, anchor);
    if (anchor.dataset.author !== who) anchor.classList.remove('cont');
    let prev = line.previousElementSibling;
    while (prev && prev.dataset.kind === 'system') prev = prev.previousElementSibling;
    const near = !!prev && prev.dataset.author === who &&
      +(line.dataset.tsn ?? 0) - +(prev.dataset.tsn ?? 0) < 90_000;
    line.classList.toggle('cont', near);
  } else logEl.appendChild(line);
  trimLog();

  account(line, { who, text, merged: false, tell: meta.tell === true,
    newlyPinged: line.dataset.kind === 'mention', wasAtBottom });
}

/** `tell`: a system line that counts as unread, since nothing else says it. */
function account(line, { who, text, merged, newlyPinged, wasAtBottom, tell = false }) {
  const seen = frame.visible && wasAtBottom;
  if (seen) scrollToEnd();
  else {
    if (!merged && (tell || line.dataset.kind !== 'system')) unread++;
    if (newlyPinged) unreadMentions++;
    paintUnread();
  }
  if (newlyPinged) bus.emit('pinged', { who, text });
}

function buildLine(who, text, { kind = '', ts = Date.now(), historical = false, links = true, lang = '' } = {}) {
  const sys = who === '*';
  const mine = who === CONFIG.name;
  const pinged = !sys && !mine && mentionsMe(text);

  // the label comes from live presence (the word a speaker declared at the door, spec/PROTOCOL.md §6a: any word,
  // shown as said, an AI's as a ◈; none, no label), never from the log
  const declared = sys || mine ? '' : declaredLabel(getPeople().find((p) => p.id === who)?.declares);

  const line = document.createElement('div');
  line.className = `line ${sys ? 'sys' : ''} ${mine ? 'me' : ''} ${declared ? 'declared' : ''} ${pinged ? 'ping' : ''}`;
  line.dataset.kind = sys ? 'system' : pinged ? 'mention' : 'chat';

  const now = ts;
  const grouped = !historical && !sys && who === lastAuthor && now - lastAt < 90_000;
  if (!historical && !sys) { lastAuthor = who; lastAt = now; }
  if (grouped) line.classList.add('cont');
  if (historical) line.classList.add('old');

  const d = new Date(now);
  const t = document.createElement('span');
  t.className = 't';
  t.textContent = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  t.title = d.toLocaleString();

  const w = document.createElement('span');
  w.className = 'who';
  w.textContent = who;
  if (declared) w.dataset.declares = declared;
  if (!sys) w.style.color = colorFor(who);
  if (!sys && !mine) {
    w.onclick = () => { open(); insertMention(who); };
    w.style.cursor = 'pointer';
  }

  const b = document.createElement('span');
  b.className = 'body';
  b.lang = typeof lang === 'string' ? lang : '';   // '' is "not known": without it the page's own English would be claimed for it
  b.append(renderBody(text, namesForHighlight(), { links }));

  line.append(t, w, b);
  applyFilter(line);
  return line;
}

bus.on('roster', () => {
  const names = getPeople().map((p) => p.id);
  names.push(CONFIG.name);
  assignColors(names);
  repaintNames();
});

function repaintNames() {
  if (!logEl) return;
  for (const w of logEl.querySelectorAll('.line .who')) {
    const line = w.closest('.line');
    if (line.classList.contains('sys')) continue;
    w.style.color = colorFor(w.textContent);
  }
  for (const m of logEl.querySelectorAll('.body .mention:not(.me)')) {
    m.style.color = colorFor(m.textContent.replace(/^@/, ''));
  }
}

function namesForHighlight() {
  const names = new Set([CONFIG.name]);
  for (const p of getPeople()) if (p.id) names.add(p.id);
  return [...names];
}

function applyFilter(line) {
  const k = line.dataset.kind;
  const show = isHidden(line.dataset.author) ? false : filter === 'all' ? true
    : filter === 'mentions' ? k === 'mention'
      : k === 'system';
  line.classList.toggle('filtered', !show);
}
function repaintFilter() {
  for (const l of logEl.children) applyFilter(l);
  scrollToEnd();
}

bus.on('hidden', () => {
  for (let i = recent.length; i--;) if (isHidden(recent[i].who)) recent.splice(i, 1);
  if (!logEl) return;
  for (const l of logEl.children) applyFilter(l);
  restartWalk(null);
});

function scrollToEnd() {
  logEl.scrollTop = logEl.scrollHeight;
  unread = 0; unreadMentions = 0;
  paintUnread();
}

function paintUnread() {
  const jump = jumpEl;
  if (jump) {
    jump.style.display = unread > 0 ? 'block' : 'none';
    jump.textContent = `${unread} new ${unreadMentions ? `· ${unreadMentions} ✱` : ''}↓`;
    jump.classList.toggle('ping', unreadMentions > 0);
  }
  frame?.badge(unread ? `<b class="${unreadMentions ? 'ping' : ''}">${unread}</b>` : '');
}

function insertMention(name) {
  const s = inputEl.selectionStart ?? inputEl.value.length;
  insertAtCursor(`${s > 0 && /[\w@-]/.test(inputEl.value[s - 1]) ? ' ' : ''}@${name} `);
}
function insertAtCursor(str) {
  const s = inputEl.selectionStart ?? inputEl.value.length;
  setInput(inputEl.value.slice(0, s) + str + inputEl.value.slice(inputEl.selectionEnd ?? s));
  const p = s + str.length;
  inputEl.setSelectionRange(p, p);
  inputEl.focus();
}

let acBox = null, acItems = [], acIndex = 0, acStart = -1, acKind = null;
let acGen = 0;   // in each row's id: a new list is a new row to a screen reader, even at the same place
const pointAC = () => inputEl.setAttribute('aria-activedescendant', `chat-ac-${acGen}-${acIndex}`);

function closeAC() {
  acBox.style.display = 'none';
  inputEl.removeAttribute('aria-activedescendant');
  acItems = []; acStart = -1; acKind = null;
}

function updateAC() {
  const v = inputEl.value;
  const caret = inputEl.selectionStart ?? v.length;
  const upto = v.slice(0, caret);

  const cmd = /^\/(\w*)$/.exec(upto);
  if (cmd) {
    const q = cmd[1].toLowerCase();
    const hits = COMMANDS.filter(({ name, listed }) => listed !== false && name.startsWith(q));
    return showAC(hits.map(({ name, help }) => ({ value: `/${name}`, label: `/${name}`, hint: help })), 0, 'cmd');
  }

  const at = /(?:^|\s)@([\w-]*)$/.exec(upto);
  if (at) {
    const q = at[1].toLowerCase();
    const hits = getPeople()
      .filter((p) => p.id.toLowerCase().includes(q) && p.id !== CONFIG.name)
      .slice(0, 8);
    return showAC(
      hits.map((p) => ({ value: `@${p.id}`, label: p.id, hint: declaredLabel(p.declares) || 'here' })),
      caret - at[1].length - 1, 'at',
    );
  }

  const emoji = shortcodesFor(upto);
  if (emoji) return showAC(emoji.hits.map(([name, e]) => ({ value: e, label: `${e} :${name}:` })), emoji.from, 'emoji');
  closeAC();
}

function showAC(items, start, kind) {
  if (!items.length) return closeAC();
  acItems = items; acIndex = 0; acStart = start; acKind = kind; acGen++;
  acBox.innerHTML = '';
  items.forEach((it, i) => {
    const row = document.createElement('div');
    row.className = `ac-row ${i === 0 ? 'on' : ''}`;
    row.id = `chat-ac-${acGen}-${i}`; row.setAttribute('role', 'option'); row.setAttribute('aria-selected', String(i === 0));
    row.innerHTML = `<span class="ac-l"></span><span class="ac-h"></span>`;
    row.querySelector('.ac-l').textContent = it.label;
    row.querySelector('.ac-h').textContent = it.hint ?? '';
    row.onmousedown = (e) => { e.preventDefault(); acIndex = i; acceptAC(); };
    acBox.appendChild(row);
  });
  acBox.style.display = 'block';
  pointAC();
}

function moveAC(d) {
  if (!acItems.length) return;
  acIndex = (acIndex + d + acItems.length) % acItems.length;
  [...acBox.children].forEach((c, i) => { c.classList.toggle('on', i === acIndex); c.setAttribute('aria-selected', String(i === acIndex)); });
  pointAC();
  acBox.children[acIndex]?.scrollIntoView({ block: 'nearest' });
}

function acceptAC() {
  const it = acItems[acIndex];
  if (!it) return;
  const v = inputEl.value;
  const caret = inputEl.selectionStart ?? v.length;
  setInput(v.slice(0, acStart) + it.value + ' ' + v.slice(caret));
  const p = acStart + it.value.length + 1;
  inputEl.setSelectionRange(p, p);
  announce(`${it.label} is in the line`);   // it took the Enter: without a word, that sounds like it was sent
  closeAC();
}

let _build = 'unknown';
versionReady.then((v) => { if (v) _build = `${String(v.sha ?? '').slice(0, 7) || 'unknown'}${v.dirty === true ? '+dirty' : ''}`; });

function audioReport() {
  const L = [];
  const probe = (label, fn) => {
    try { L.push(`${label}: ${fn()}`); }
    catch (e) { L.push(`${label}: unreadable (${(e?.message ?? e)})`); }
  };

  probe('transport', () => window.__voiceTransport ?? '(none — voice never initialised)');
  probe('mic', () => {
    const on = typeof window.__sfuMicOn === 'function' ? window.__sfuMicOn() : null;
    return on === null ? 'unknown (no sfu bridge)' : (on ? 'ON' : 'off');
  });
  probe('ice', () => {
    const d = typeof window.relayDiag === 'function' ? window.relayDiag() : null;
    if (!d) return 'unknown (no diag)';
    return `${d.iceConnectionState ?? '?'} / conn=${d.connectionState ?? '?'}`;
  });
  probe('speakers', () => {
    const d = typeof window.relayDiag === 'function' ? window.relayDiag() : null;
    const s = d?.speakers ?? d?.peers;
    if (!s) return 'unknown';
    const list = (Array.isArray(s) ? s : Object.entries(s).map(([id, v]) => ({ id, ...v })))
      .map((x) => (typeof x === 'string' ? x : `${x.id}${x.hasStream === false ? '(no stream)' : ''}`));
    return list.length ? `${list.length} — ${list.join(', ')}` : 'none attached';
  });
  // playback can fail silently (packets arrive, the <audio> element refuses to start): say so
  probe('playback', () => {
    const entries = typeof window.__voiceSpeakerEls === 'function' ? window.__voiceSpeakerEls() : null;
    if (!entries) return 'unknown (transport exposes no elements)';
    if (!entries.length) return 'no speaker elements yet';
    let playing = 0, paused = 0;
    const stuck = [];
    for (const { id, audio } of entries) {
      if (audio?.paused) { paused++; stuck.push(id); } else playing++;
    }
    return `${entries.length} — ${playing} playing, ${paused} paused`
      + (paused ? `  ← ${stuck.join(', ')} held; tap the page to unlock` : '');
  });
  probe('captions', () => {
    const has = !!(window.SpeechRecognition ?? window.webkitSpeechRecognition);
    if (!has) return 'no SpeechRecognition in this browser';
    return `${window.__sttOn?.() ? 'ON' : 'off'}`
      + (window.__sttTally ? ` [${window.__sttTally()}]` : '')
      + (window.__sttLast ? ` — last: ${window.__sttLast}` : ' — no events yet');
  });
  probe('panel', () => `${lastWhy('tts-section')} | ${lastWhy('tts-list')}`);
  probe('source', () => lastWhy('publish'));
  probe('secure', () => `${window.isSecureContext} · isolated=${window.crossOriginIsolated}`);

  L.push(`build: ${_build}`);
  return 'audio ▸ ' + L.join('  ·  ');
}

function sttReport() {
  const parts = [`build ${_build}`];
  // the recognizer's language: a wrong one returns confident nothing (nomatch) rather than an error
  try { if (window.__sttLang) parts.push(`lang ${window.__sttLang}`); } catch { }
  try { parts.push(window.__sttOn?.() ? 'stt ON' : 'stt off'); } catch { parts.push('stt ?'); }
  try { parts.push(window.__sttTally ? window.__sttTally() : 'NO TALLY (stale page)'); }
  catch (e) { parts.push(`tally unreadable: ${e?.message ?? e}`); }
  try { if (window.__sttLast) parts.push(`last: ${window.__sttLast}`); } catch { }
  return 'stt ▸ ' + parts.join(' · ');
}

const nameHere = (arg) => { const q = arg.replace(/^@/, '').toLowerCase(); return [...getPeople().map((p) => p.id), ...hiddenPeople().map((p) => p.name)].find((n) => n.toLowerCase() === q) ?? arg; };

const CHAT_LOCAL = {
  w() { logChat('*', 'Whispers were removed — chat is public. Use @name to address someone.'); },
  ghost() { logChat('*', "ghost was removed: you can't hide your body in a world (spectators, who have none, aren't listed). To stop seeing and hearing someone yourself, /block them; to remove them, /kick or /ban."); },
  name(rest, arg) {
    if (!arg) { logChat('*', `you are ${CONFIG.name} — renaming mid-visit isn't supported yet (?join=1 re-opens the join screen; a Discord-verified name is Discord's)`); return; }
    bus.emit('command', { cmd: 'rename', arg });
  },
  block(rest, arg) {
    if (!arg) { const l = hiddenPeople(); logChat('*', l.length ? `blocked or muted by you: ${l.map((p) => `${p.name} (${p.hide ? 'blocked' : 'muted'})`).join(', ')}` : 'you have blocked nobody. /block <name>: you stop seeing, hearing and reading them'); return; }
    logChat('*', blockNamed(nameHere(arg)) ?? `nobody called ${arg} is here to block`);
  },
  unblock(rest, arg) {
    const id = idFor(nameHere(arg));
    logChat('*', id && setHidden(id, 'hide', false, nameHere(arg)) ? `${arg} is unblocked` : `you haven't blocked anyone called ${arg || '…'}`);
  },
  me(rest, arg) { if (arg) onSend(`* ${CONFIG.name} ${arg}`); },
  who() {
    const list = getPeople().map((p) => p.id).join(', ');
    logChat('*', `here now: ${list || 'just you'}`, '', { answer: true });
  },
  clear() {
    logEl.innerHTML = '';
    lastAuthor = null;
  },
  audio(rest, arg) {
    // /audio: the phone's own console (Android Chrome has none on-device). Local by default; `say` puts the short
    // form into the room.
    const mode = (arg || '').trim().toLowerCase();
    if (mode === 'say') { onSend(sttReport()); return; }
    logChat('*', mode === 'stt' ? sttReport() : audioReport());
  },
};

function submitLine(v) {
  sentHistory.push(v);
  while (sentHistory.length > 50) sentHistory.shift();
  try { localStorage.setItem(HISTORY, JSON.stringify(sentHistory.slice(-20))); } catch { }
  if (v.startsWith('/')) { runCommand(v); return; }
  onSend(v.slice(0, 4000));
}

function runCommand(raw) {
  const [cmd, ...rest] = raw.slice(1).split(/\s+/);
  const arg = rest.join(' ');
  const typed = cmd.toLowerCase();
  const row = resolveCommand(typed);
  const canon = row?.name ?? typed;
  if (CHAT_LOCAL[canon]) { CHAT_LOCAL[canon](rest, arg); return true; }
  if (row?.retired) { logChat('*', row.retired); return true; }
  if (row) {
    const a = row.aliasAsAction && typed !== row.name ? `${arg} ${typed}`.trim() : arg;
    bus.emit('command', { cmd: row.name, arg: a });
    return true;
  }
  logChat('*', `unknown command /${cmd} — try /help`);
  return true;
}

export const chat = {
  open() {
    frame.show();
    inputEl.focus();
    scrollToEnd();
  },
  close() { setInput(''); closeAC(); focusWorld(inputEl); },
  get isOpen() { return document.activeElement === inputEl; },
  toggle() { frame.toggle(); },
  submit: (text) => { const v = String(text ?? '').trim(); if (v) submitLine(v); },
  frame: () => frame,
  unreadCounts: () => ({ unread, mentions: unreadMentions }),
  markRead: () => { unread = 0; unreadMentions = 0; paintUnread(); },
};
const open = chat.open;

const SIDE_LS = 'ew-chat-side';
// The side-pane nodes, captured from the markup initChat itself wrote: mods mount markup with these public classes
// (docs/guide/MODDING-UI.md §3) into frame bodies after initChat, so a class lookup could find a mod's node instead.
let sideEls = null;
const sideEl = (k) => { const n = sideEls?.[k] ?? null; return n?.isConnected ? n : null; };
let sideSt = { w: 150, open: false, pos: 'left' };
function initSidePane() {
  try { sideSt = { ...sideSt, ...JSON.parse(localStorage.getItem(SIDE_LS) || '{}') } } catch {}
  const tog = sideEl('tog');
  if (tog) tog.onclick = toggleSide;
  const head = sideEl('head');
  if (head) {
    head.setAttribute('role', 'button'); head.tabIndex = 0;
    head.addEventListener('click', () => { if (sideSt.open) toggleSide(); });
    head.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && sideSt.open) { e.preventDefault(); e.stopPropagation(); toggleSide(); }   // keys: none — the People Here toggle's Enter / Space (a button's own keys)
    });
  }

    const list = sideEl('list');
    const nameOf = (row) => row?.dataset?.name ?? null;
    list?.addEventListener('dblclick', (e) => {
      const row = e.target?.closest?.('.who-row');
      if (!row || row.classList.contains('self')) return;
      const name = nameOf(row);
      if (name) mentionPerson(name);
    });
    // The person menu (people.js): desktop right-click (and the menu key); a phone's long-press (500 ms) opens a
    // bottom sheet; in a headset a trigger on a row expands an inline strip (no popups in VR). Chrome's own
    // long-press cancels the pointer and fires contextmenu around 500 ms: that contextmenu (from touch, or during
    // our pending press) is the sheet; whichever comes first opens it.
    list?.addEventListener('contextmenu', (e) => {
      const row = e.target?.closest?.('.who-row'); if (!row || !personUi || row.classList.contains('self')) return;
      e.preventDefault();
      const touch = e.pointerType === 'touch' || e.pointerType === 'pen' || !!press || touchAt > performance.now() - 1500;
      if (press) { clearTimeout(press.t); press = null; }
      if (touch) personUi.sheetFor(nameOf(row)); else personUi.menuAt(nameOf(row), e.clientX, e.clientY);
    });
    list?.addEventListener('keydown', (e) => {
      const row = e.target?.closest?.('.who-row'); if (!row || !personUi || row.classList.contains('self')) return;
      if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) { e.preventDefault(); e.stopPropagation(); const r = row.getBoundingClientRect(); personUi.menuAt(nameOf(row), r.left + 12, r.bottom); }
    });
    let press = null, touchAt = -1e9;
    list?.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse') touchAt = performance.now();
      const row = e.target?.closest?.('.who-row'); if (!row || !personUi || row.classList.contains('self') || e.pointerType === 'mouse') return;
      const name = nameOf(row), x = e.clientX, y = e.clientY;
      press = { x, y, name, t0: e.timeStamp, t: setTimeout(() => { press = null; personUi.sheetFor(name); }, LONG_PRESS_MS) };
    });
    // a release or a real move abandons the press; a pointercancel doesn't (Chrome sends one at its own long-press,
    // which is this very gesture, and its contextmenu follows, above; a scroll has already moved the finger past 10 px)
    const unpress = (e) => { if (!press || e.type === 'pointercancel') return; if (e.type === 'pointermove' && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 10) return;
      const held = e.type === 'pointerup' && e.timeStamp - press.t0 >= LONG_PRESS_MS, name = press.name;
      clearTimeout(press.t); press = null; if (held) personUi.sheetFor(name); };
    for (const ev of ['pointerup', 'pointercancel', 'pointermove']) list?.addEventListener(ev, unpress);
    list?.addEventListener('click', (e) => {
      if (!personUi?.presenting?.()) return;
      if (e.target?.closest?.('.pm-strip')) return;
      const row = e.target?.closest?.('.who-row'); if (!row || row.classList.contains('self')) return;
      const name = nameOf(row);
      stripName = stripName === name ? null : name; paintSide(true);
    });
  const grip = sideEl('grip');
  grip?.addEventListener('pointerdown', (e) => {
    if (!sideSt.open) return;
    e.preventDefault();
    e.stopPropagation();
    const x0 = e.clientX, w0 = sideSt.w;
    const move = (ev) => {
      const d = sideSt.pos === 'left' ? ev.clientX - x0 : x0 - ev.clientX;
      sideSt.w = Math.max(72, Math.min(260, w0 + d)); applySide();
    };
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); saveSide(); };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  });
  bus.on('roster', () => { paintSide(); paintWho(); });
  bus.on('presence:me', () => { paintSide(); paintWho(); });
  bus.on('speech-state', () => paintSide());
  setInterval(() => { if (frame?.visible && sideSt.open) paintSide(); }, 2000);
  applySide();
}
const saveSide = () => { try { localStorage.setItem(SIDE_LS, JSON.stringify(sideSt)) } catch {} };
function toggleSide() { sideSt.open = !sideSt.open; applySide(); saveSide(); }
let whoChip = null;
function paintWho() {
  const chip = whoChip?.isConnected ? whoChip : null;
  if (!chip) return;
  const people = getPeople(), others = people.filter((p) => !p.me).length;
  const dots = [...people.filter((p) => !p.me), ...people.filter((p) => p.me)].slice(0, 3).map((p) =>
    `<span class="who-dot" data-presence="${esc(presenceMark(p))}" style="background:${colorFor(p.id)}"></span>`).join('');
  chip.innerHTML = `<span class="who-dots">${dots}</span><span class="who-n">${others === 0 ? 'just you' : `${people.length} here`}</span>`;
  const bar = chip.parentElement, left = sideSt.pos === 'left';
  if (left && bar.firstElementChild !== chip) bar.prepend(chip);
  else if (!left && bar.lastElementChild !== chip) bar.appendChild(chip);
  chip.classList.toggle('at-left', left);
  chip.hidden = !!sideSt.open;
  chip.setAttribute('aria-expanded', String(!!sideSt.open));
  chip.title = 'people here';
}
function applySide() {
  const side = sideEl('side');
  if (!side) return;
  side.classList.toggle('closed', !sideSt.open);
  sideEl('cols')?.classList.toggle('side-closed', !sideSt.open);
  paintWho();
  side.style.width = sideSt.open ? `${sideSt.w}px` : '';
  const left = sideSt.pos === 'left';
  const chev = (sideSt.open !== left) ? '›' : '‹';
  const t = sideEl('tog'); if (t) t.textContent = chev;
  const head = sideEl('head');
  if (head) { head.dataset.chev = chev; head.title = 'hide people here'; }
  paintSide();
}
const LONG_PRESS_MS = 500;
let stripName = null;
function paintSide(force = false) {
  const side = sideEl('side');
  if (!side || !sideSt.open) return;
  if (stripName && !force && sideEl('list')?.querySelector('.pm-strip')?.childElementCount) return;
  const people = getPeople();
  const others = people.filter((p) => !p.me).length;
  sideEl('head').textContent =
    others === 0 ? 'just you' : `${others} other${others === 1 ? '' : 's'} here`;
  const earshot = (p) => { const near = p.me ? null : inEarshot(p.id); return near == null ? '' : ` title="${near ? 'in earshot' : 'out of earshot'}"`; };
  const html = people.length
      ? people.map((p) => `<button type="button" class="who-row ${p.me ? 'self' : ''}" data-name="${esc(p.id)}"${earshot(p)}${p.me || !personUi ? '' : ' aria-haspopup="menu"'}>
          <span class="who-mark" data-presence="${esc(presenceMark(p))}" title="${esc(presenceLabel(p))}"></span>
          <span class="n" style="color:${colorFor(p.id)}">${esc(p.id)}${p.me ? ' (you)' : ''}</span>${personUi ? personUi.crownHtml(p.id) : ''}${personUi?.muted?.(p.id) ? '<span class="who-muted" title="muted by a moderator" aria-label="muted">⊘</span>' : ''}
          <span class="d">${p.dist == null ? '' : p.dist.toFixed(0) + 'm'}</span></button>${isHidden(p.id) ? '<div class="who-mine">blocked by you</div>' : isMuted(p.id) ? '<div class="who-mine">muted for you</div>' : ''}${stripName === p.id && personUi ? '<div class="pm-strip" data-for="' + esc(p.id) + '"></div>' : ''}`).join('')
    : '<div class="who-empty">nobody yet</div>';
  const listEl = sideEl('list');
  if (listEl._html === html && !force) return;
  listEl.innerHTML = html; listEl._html = html;
  const strip = stripName && listEl.querySelector('.pm-strip');
  if (strip) personUi.stripFor(stripName, strip);
}

const CFS_LS = 'ew-chat-fs';
function applyChatPrefs() {
  // logEl, not a .chat-log lookup: a mod's .chat-log in the chat body would win the query (MODDING-UI §3)
  if (logEl) logEl.style.fontSize = `${chatFs}px`;
  sideEl('cols')?.classList.toggle('side-left', sideSt.pos === 'left');
}
let gearToggle = null, gearAnchor = null, placeGear = () => {};
let chatFs = 14;
const CMD_LS = 'ew-chat-md';
let chatMd = true;
try { chatMd = localStorage.getItem(CMD_LS) !== '0' } catch {}
const CAT_LS = 'ew-chat-at-only';   // my bare name is no mention, for a name that is an ordinary word
let atOnly = false;
try { atOnly = localStorage.getItem(CAT_LS) === '1' } catch {}
export const chatMarkdownOn = () => chatMd;
try { chatFs = Math.min(20, Math.max(11, parseFloat(localStorage.getItem(CFS_LS)) || 14)) } catch {}
function initChatGear() {
  const pop = frame.body.querySelector('.chat-gearpop');
  placeGear = () => {
    if (pop.hidden || !gearAnchor) return;
    const a = gearAnchor.getBoundingClientRect(), f = frame.el.getBoundingClientRect();
    const body = frame.body.getBoundingClientRect();
    const minTop = Math.max(4, body.top - f.top + 4);
    const bottom = Math.min(frame.el.clientHeight, body.bottom - f.top) - 4;
    const below = a.bottom - f.top + 6, above = a.top - f.top - 6;
    pop.style.maxHeight = 'none';
    const height = pop.offsetHeight;
    const roomBelow = bottom - below, roomAbove = above - minTop;
    const down = height <= roomBelow || (height > roomAbove && roomBelow >= roomAbove);
    const room = Math.max(1, down ? roomBelow : roomAbove);
    pop.style.maxHeight = `${room}px`;
    pop.style.top = `${down ? below : Math.max(minTop, above - Math.min(height, room))}px`;
    pop.style.right = `${Math.max(4, Math.min(f.right - a.right, frame.el.clientWidth - pop.offsetWidth - 4))}px`;
  };
  const paintPop = () => {
    pop.innerHTML = `
      <div class="gp-row"><span>text size</span>
        <button data-fs="-1">−a</button><b>${chatFs}</b><button data-fs="1">+A</button></div>
      <div class="gp-row"><span>markdown</span>
        <button data-md="1" class="${chatMd ? 'on' : ''}">on</button>
        <button data-md="0" class="${!chatMd ? 'on' : ''}">off</button></div>
      <div class="gp-row"><span>mentions</span>
        <button data-at="0" class="${!atOnly ? 'on' : ''}" title="your name, with or without an @">my name</button>
        <button data-at="1" class="${atOnly ? 'on' : ''}" title="for a name that is an ordinary word">only @name</button></div>
      <div class="gp-row"><span>People Here</span>
        <button data-side="left" class="${sideSt.pos === 'left' ? 'on' : ''}">left</button>
        <button data-side="right" class="${sideSt.pos !== 'left' ? 'on' : ''}">right</button></div>`;
    mountAttentionControls(pop);
    placeGear();
  };
  pop.onclick = (e) => {
    const fs = e.target?.dataset?.fs, sd = e.target?.dataset?.side, md = e.target?.dataset?.md, at = e.target?.dataset?.at;
    if (md != null) {
      chatMd = md === '1';
      try { localStorage.setItem(CMD_LS, md) } catch {}
    } else if (at != null) {
      atOnly = at === '1';
      try { localStorage.setItem(CAT_LS, at) } catch {}
    } else if (fs) {
      chatFs = Math.min(20, Math.max(11, chatFs + Number(fs)));
      try { localStorage.setItem(CFS_LS, String(chatFs)) } catch {}
    } else if (sd) {
      sideSt.pos = sd; saveSide();
    } else return;
    applyChatPrefs(); applySide(); paintPop();
  };
  gearToggle = (anchor) => {
    pop.hidden = !pop.hidden;
    anchor.setAttribute('aria-expanded', String(!pop.hidden));
    gearAnchor = anchor;
    if (!pop.hidden) {
      paintPop();
    }
  };
  const gear = frame.body.querySelector('.chat-compose > .chat-gear');
  if (gear) {
    gear.innerHTML = fsvg('gear-six', 14);
    gear.onclick = (e) => { e.stopPropagation(); gearToggle(gear); };
  }
  const closePop = () => { if (!pop.hidden && gearAnchor) gearToggle(gearAnchor); };
  document.addEventListener('pointerdown', (e) => {
    if (!pop.hidden && !pop.contains(e.target) && !gearAnchor?.contains(e.target)) closePop();
  }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !pop.hidden && gearAnchor) { e.preventDefault(); closePop(); } });   // on document: before the window's cancel fallback
  applyChatPrefs();
}

const INPUT_MAX_LINES = 6, INPUT_MAX_SHARE = 0.4;
function sizeInput() {
  if (!inputEl) return;
  const cs = getComputedStyle(inputEl);
  const line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.35;
  const chrome = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0) + (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
  const pane = inputEl.closest('.fr-body')?.clientHeight || innerHeight;
  const max = Math.max(line + chrome, Math.min(line * INPUT_MAX_LINES + chrome, pane * INPUT_MAX_SHARE));
  inputEl.style.height = 'auto';
  const want = inputEl.value ? inputEl.scrollHeight + (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0) : line + chrome;
  inputEl.style.height = `${Math.min(want, max)}px`;
  inputEl.style.overflowY = want > max + 1 ? 'auto' : 'hidden';
}
function setInput(v) { if (!inputEl) return; inputEl.value = v; sizeInput(); }

export function initChat({ send, typing, people, person }) {
  personUi = person ?? null;
  initAttention({ bus, me: () => CONFIG.name, scope: () => CONFIG.world, mentions: mentionsMe });
  onSend = send;
  onTyping = typing ?? (() => {});
  getPeople = people ?? (() => []);

  frame = makeFrame('chat', {
    title: 'Chat',
    x: 10, y: -10, w: 390, h: 200, minW: 240, minH: 100,
      className: 'chat-frame',
      onResize: () => { placeGear(); clearTimeout(_arrowT); _arrowT = setTimeout(() => paintTabs(), 120); },
  });

  frame.body.innerHTML = `
    <div class="chat-cols">
      <div class="chat-main">
        <div class="chat-tabs"></div>
        <div id="chatlog" class="chat-log" role="log" aria-label="chat messages" aria-live="off"></div>
        <button id="chat-jump" class="chat-jump"></button>
        <div class="chat-typing"></div>
        <div class="chat-compose">
          <div id="chat-ac" class="ac panel" role="listbox" aria-label="suggestions"></div>
          <textarea id="chatline" rows="1" aria-label="say something" aria-autocomplete="list" aria-controls="chat-ac" enterkeyhint="send" placeholder="say something…  @ to mention · / for commands"></textarea>
          <button type="button" class="chat-gear" title="chat options" aria-expanded="false" aria-haspopup="dialog"></button>
        </div>
      </div>
      <button class="chat-side-tog" title="People Here"></button>
      <div class="chat-side closed">
        <div class="chat-side-grip"></div>
        <div class="chat-side-head"></div>
        <div class="chat-side-list"></div>
      </div>
    </div>
    <div class="chat-gearpop panel" hidden></div>`;
  { const cols = frame.body.querySelector(':scope > .chat-cols');
    sideEls = cols ? {
      cols,
      tog: cols.querySelector(':scope > .chat-side-tog'),
      side: cols.querySelector(':scope > .chat-side'),
      grip: cols.querySelector(':scope > .chat-side > .chat-side-grip'),
      head: cols.querySelector(':scope > .chat-side > .chat-side-head'),
      list: cols.querySelector(':scope > .chat-side > .chat-side-list'),
    } : null; }
  frame.sidePane = (k) => sideEl(k);
  logEl = frame.body.querySelector('#chatlog');
  tabsEl = frame.body.querySelector(':scope > .chat-cols > .chat-main > .chat-tabs');
  initSidePane();
  initChatGear();

  inputEl = frame.body.querySelector('#chatline');
  inputEl.addEventListener('focus', () => requestAnimationFrame(sizeInput));
  if (globalThis.ResizeObserver) new ResizeObserver(() => sizeInput()).observe(frame.body);
  acBox = frame.body.querySelector('#chat-ac');
  closeAC();

  paintTabs();

  jumpEl = frame.body.querySelector('#chat-jump'); jumpEl.onclick = scrollToEnd;
  logEl.addEventListener('scroll', () => {
    if (logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 48 &&
        (unread || unreadMentions)) {
      unread = 0; unreadMentions = 0; paintUnread();
    }
    if (logEl.scrollTop < 60) loadOlder();
  });

  inputEl.addEventListener('input', (e) => {
    typeShortcode(inputEl, e);
    sizeInput();
    updateAC();
    const now = performance.now();
    if (inputEl.value.trim() && now - lastTypingSent > 2500) {
      lastTypingSent = now;
      onTyping(null);
    }
  });
  inputEl.addEventListener('blur', () => setTimeout(closeAC, 120));
  inputEl.addEventListener('keydown', (e) => {
    e.stopPropagation();

    if (acItems.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); return moveAC(1); }   // keys: none — the chat box's ↑↓ through its autocomplete
      if (e.key === 'ArrowUp') { e.preventDefault(); return moveAC(-1); }   // keys: none — the chat box's ↑↓ through its autocomplete
      if (e.key === 'Tab' || (e.key === 'Enter' && acKind)) { e.preventDefault(); return acceptAC(); }
      if (e.key === 'Escape') { e.preventDefault(); return closeAC(); }
    }

    if (e.key === 'Escape') { chat.close(); return; }

    if (e.key === 'ArrowUp' && !inputEl.value.trim() || (e.key === 'ArrowUp' && historyIdx >= 0 && !inputEl.value.slice(0, inputEl.selectionStart ?? 0).includes('\n'))) {   // keys: none — the chat box's ↑ recalls what you sent
      if (sentHistory.length) {
        e.preventDefault();
        historyIdx = Math.min(historyIdx + 1, sentHistory.length - 1);
        setInput(sentHistory[sentHistory.length - 1 - historyIdx]);
        inputEl.setSelectionRange(inputEl.value.length, inputEl.value.length);
      }
      return;
    }
    if (e.key === 'ArrowDown' && historyIdx >= 0 && !inputEl.value.slice(inputEl.selectionEnd ?? inputEl.value.length).includes('\n')) {   // keys: none — the chat box's ↓ steps back through what you sent
      e.preventDefault();
      historyIdx--;
      setInput(historyIdx < 0 ? '' : sentHistory[sentHistory.length - 1 - historyIdx]);
      return;
    }

    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      const v = inputEl.value.trim();
      setInput('');
      historyIdx = -1;
      closeAC();
      if (!v) { focusWorld(inputEl); return; }
      submitLine(v);
    }
  });

  for (const row of COMMANDS) {
    if (row.listed === false) continue;
    const needsArg = new RegExp(`^/${row.name} (<|\\[(name|thing|person)\\b)`).test(row.help);
    registerAction({
      id: `cmd:${row.name}`, title: `/${row.name}`, group: 'commands', detail: row.help,
      keywords: [...(row.aliases ?? []), row.help.replace(/^\/\S+\s*/, '').replace(/[<>[\]—|"]/g, ' ')],
      ...(needsArg ? { fill: `/${row.name} ` } : { run: () => submitLine(`/${row.name}`) }),
    });
  }

  try { sentHistory.push(...(JSON.parse(localStorage.getItem(HISTORY) ?? '[]'))); } catch { }

  return chat;
}

/** Open chat with `@name ` at the cursor: the person menu's Mention, a double-click in People Here, the name card's
 *  button. A public line that names them (their attention ping), never a private one: world chat has no private channel. */
export function mentionPerson(name) {
  if (!name) return;
  chat.open();
  insertMention(name);
  inputEl.focus();
}

function setFilter(f) {
  filter = f;
  paintTabs();
  repaintFilter();
}

let _arrowT = null;
let tabsEl = null;

function paintTabs() {
  const bar = tabsEl;
  if (!bar) return;
  bar.innerHTML = '';
  const left = document.createElement('button');
  left.className = 'tabarrow'; left.type = 'button'; left.textContent = '\u2039';
  left.title = 'scroll tabs left'; left.setAttribute('aria-label', 'scroll tabs left');
  const scroll = document.createElement('div');
  scroll.className = 'tabscroll';
  const right = document.createElement('button');
  right.className = 'tabarrow'; right.type = 'button'; right.textContent = '\u203a';
  right.title = 'scroll tabs right'; right.setAttribute('aria-label', 'scroll tabs right');
  const STEP = 90;
  left.onclick = (e) => { e.stopPropagation(); scroll.scrollLeft -= STEP; };
  right.onclick = (e) => { e.stopPropagation(); scroll.scrollLeft += STEP; };
  const paintArrows = () => {
    const over = scroll.scrollWidth > scroll.clientWidth + 1;
    left.hidden = !over || scroll.scrollLeft <= 0;
    right.hidden = !over || scroll.scrollLeft + scroll.clientWidth >= scroll.scrollWidth - 1;
  };
  scroll.addEventListener('scroll', paintArrows);
    // watch the scroller itself: paintTabs and onResize both measure before the browser applies a new width; a
    // ResizeObserver fires after layout
    if (typeof ResizeObserver === 'function') {
      try { new ResizeObserver(() => paintArrows()).observe(scroll); } catch { }
    }
  bar.append(left, scroll, right);
  const mk = (key, label) => {
    const b = document.createElement('button');
    b.className = filter === key ? 'on' : '';
    b.setAttribute('aria-pressed', String(filter === key));
    const lbl = document.createElement('span');
    lbl.textContent = label;
    b.append(lbl);
    b.onclick = () => setFilter(key);
    scroll.appendChild(b);
  };
  mk('all', 'all');
  mk('mentions', 'mentions');
  mk('system', 'system');
  const who = document.createElement('button');
  who.type = 'button'; who.className = 'chat-who';
  who.onclick = (e) => { e.stopPropagation(); toggleSide(); };
  bar.appendChild(who);
  whoChip = who;
  paintWho();
  paintArrows();
  const active = scroll.querySelector('button.on');
  if (active) {
      // 'nearest' moves the minimum to make a partly clipped tab whole; again after layout, when scrollWidth is real
      const bring = () => active.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
    bring();
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { bring(); paintArrows(); });
  }
  // the scroller has no measurable width until layout runs
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(paintArrows);
}

const typers = new Map();
let lastTypingSent = 0;
export function noteTyping(id) {
  typers.set(id, performance.now() + 4000);
  paintTypers();
}
function paintTypers() {
  const el = frame?.body.querySelector('.chat-typing');
  if (!el) return;
  const now = performance.now();
  for (const [id, exp] of typers) if (exp < now) typers.delete(id);
  const names = [...typers.keys()];
  el.textContent = names.length === 0 ? ''
    : names.length === 1 ? `${names[0]} is typing…`
      : names.length === 2 ? `${names[0]} and ${names[1]} are typing…`
        : `${names.length} people are typing…`;
  el.style.display = names.length ? 'block' : 'none';
}
setInterval(paintTypers, 1200);

bus.on('pinged', () => {
  frame?.el.classList.add('flash');
  setTimeout(() => frame?.el.classList.remove('flash'), 1400);
});

const CANNED = ['hello', 'yes', 'no', 'one moment', 'come here', 'thank you'];
export const chatXRPanel = {
  id: 'chat', title: 'Chat',
  fields: () => [
    ...(recent.length ? recent.slice(-8).map((l, i) => ({ t: 'info', label: l.who === '*' ? '·' : String(l.who).slice(0, 12), value: l.text }))
                      : [{ t: 'info', label: '·', value: 'nothing said yet' }]),
    ...CANNED.map((c) => ({ t: 'btn', k: `say:${c}`, label: c })),
  ],
  dispatch: (k) => { if (k?.startsWith('say:')) onSend?.(k.slice(4)); },
};
