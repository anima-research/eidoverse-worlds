export const CAPTIONS_MAX_LINES = 20;
export const CAPTION_TEXT_MAX = 240;
export const CAPTIONS_TITLE_MAX = 120;
export const CAPTIONS_SPEAKER_MAX = 48;
export const CAPTION_SESSION_MAX = 64;
/** Sessions are `<ISO attach time>-<nonce>`: ordered by when the bot attached. */
export const SESSION_RX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z-[A-Za-z0-9]{2,16}$/;
const KNOWN_KEYS = new Set(['session', 'n', 'gen', 'title', 'mediaTime', 'window']);

function cleanText(s, max) {
  return String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Mint a session id: attach time first so sessions sort by attach. */
export function mintSession(now = new Date(), nonce = Math.random().toString(36).slice(2, 8)) {
  return `${now.toISOString()}-${nonce}`;
}

/** One caption LINE, validated: finite non-negative times in order, non-empty text. */
export function normalizeCaption(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return null;
  const t0 = Number(c.t0), t1 = Number(c.t1);
  if (!Number.isFinite(t0) || !Number.isFinite(t1) || t0 < 0 || t1 < t0) return null;
  const text = cleanText(c.text, CAPTION_TEXT_MAX);
  if (!text) return null;
  const out = { t0: Math.round(t0 * 100) / 100, t1: Math.round(t1 * 100) / 100, text };
  const speaker = cleanText(c.speaker, CAPTIONS_SPEAKER_MAX);
  if (speaker) out.speaker = speaker;
  return out;
}

/** The `caption` verb's args, shape-checked: `ok:false` carries WHY (the
 *  refusal the door sends), `ok:true` the normalized args that become
 *  history. Pure — the sequencer's validator and the bot's own pre-check
 *  are the same function. */
export function normalizeCaptionArgs(a) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return { ok: false, why: 'caption wants {id, session, n, t0, t1, text, speaker?, title?} or {id, session, end: true}' };
  const id = String(a.id ?? '').slice(0, 64);
  const session = String(a.session ?? '');
  if (!id) return { ok: false, why: 'caption wants an entity id' };
  if (!session || session.length > CAPTION_SESSION_MAX || !SESSION_RX.test(session)) {
    return { ok: false, why: 'caption wants a session of the form <ISO attach time>Z-<nonce> (shared/captions.js mintSession)' };
  }
  if (a.end === true) return { ok: true, args: { id, session, end: true } };
  const n = Number(a.n);
  if (!Number.isInteger(n) || n < 1) return { ok: false, why: 'caption wants an integer n ≥ 1, monotonic within the session' };
  const line = normalizeCaption(a);
  if (!line) return { ok: false, why: `caption wants finite t0 ≤ t1 ≥ 0 and non-empty text (≤${CAPTION_TEXT_MAX} chars)` };
  const args = { id, session, n, ...line };
  const title = cleanText(a.title, CAPTIONS_TITLE_MAX);
  if (title) args.title = title;
  return { ok: true, args };
}

/** Why the folded bag refuses these (already normalized, server-stamped)
 *  args, or null. Lives HERE, before append, so a refusal never becomes
 *  history: a superseded leg (a lower generation than the one that wrote
 *  the bag), a duplicate or old `n` in the bag's session, or an `end` for a
 *  session that is not the current one. `gen` is the sequencer's stamp
 *  (vCaption); entries that predate it read as generation 0. */
export function captionRefusal(bag, args) {
  const cur = bag && typeof bag === 'object' ? bag : null;
  if (!cur) return args.end ? `"${args.id}" has no captions to end` : null;
  const g = Number(args.gen) || 0, cg = Number(cur.gen) || 0;
  if (g < cg) return `"${args.id}" is captioned by a newer leg (generation ${cg}; yours is ${g}) — a superseded captioner`;
  if (args.end) {
    if (cur.session !== args.session) return `"${args.id}" is captioned under session ${cur.session}, not ${args.session}`;
    return null;
  }
  if (args.session === cur.session && args.n <= (Number(cur.n) || 0)) {
    return `caption n=${args.n} is not after the folded high-water n=${cur.n} for session ${cur.session} — duplicate or out of order`;
  }
  return null;
}

/** Fold normalized args into the bag (pure; returns the new bag, or null when
 *  the screen went quiet). A new session starts a fresh window; the same
 *  session appends and keeps the newest MAX_LINES. */
export function foldCaption(bag, args) {
  if (args.end) return null;
  const cur = bag && typeof bag === 'object' && bag.session === args.session ? bag : null;
  const line = { t0: args.t0, t1: args.t1, text: args.text, ...(args.speaker ? { speaker: args.speaker } : {}) };
  const window = [...(Array.isArray(cur?.window) ? cur.window : []), line].slice(-CAPTIONS_MAX_LINES);
  const title = args.title ?? cur?.title;
  return {
    session: args.session, n: args.n, gen: Number(args.gen) || 0,
    ...(title ? { title } : {}),
    mediaTime: Math.max(args.t1, Number(cur?.mediaTime) || 0),
    window,
  };
}

/** Validate a folded bag as a reader (look(), an overlay). `ok:false` carries
 *  WHY; `ok:true` the normalized captions plus notes for anything coerced. */
export function normalizeCaptions(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, why: 'captions must be an object {session, n, window: [...], title?, mediaTime?}' };
  }
  if (!Array.isArray(data.window)) return { ok: false, why: 'window must be an array of {t0, t1, text, speaker?}' };
  const notes = [];
  const unknown = Object.keys(data).filter((k) => !KNOWN_KEYS.has(k) && !k.startsWith('_'));
  if (unknown.length) notes.push(`ignored: ${unknown.join(', ')} (accepted: ${[...KNOWN_KEYS].join(', ')})`);
  let dropped = 0;
  let window = [];
  for (const c of data.window) {
    const n = normalizeCaption(c);
    if (n) window.push(n); else dropped++;
  }
  if (dropped) notes.push(`${dropped} malformed caption${dropped === 1 ? '' : 's'} dropped`);
  if (window.length > CAPTIONS_MAX_LINES) {
    notes.push(`window clipped to the newest ${CAPTIONS_MAX_LINES} of ${window.length}`);
    window = window.slice(-CAPTIONS_MAX_LINES);
  }
  const captions = { window };
  const session = String(data.session ?? '');
  if (session) captions.session = session.slice(0, CAPTION_SESSION_MAX);
  const n = Number(data.n);
  if (Number.isInteger(n) && n >= 0) captions.n = n;
  const gen = Number(data.gen);
  if (Number.isInteger(gen) && gen >= 0) captions.gen = gen;
  const title = cleanText(data.title, CAPTIONS_TITLE_MAX);
  if (title) captions.title = title;
  const mt = Number(data.mediaTime);
  if (Number.isFinite(mt) && mt >= 0) captions.mediaTime = Math.round(mt * 100) / 100;
  else if (window.length) captions.mediaTime = window[window.length - 1].t1;
  return { ok: true, captions, notes };
}

/** mm:ss or h:mm:ss for a media time in seconds. */
export function clock(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const mm = String(m).padStart(h ? 2 : 1, '0'), ss = String(r).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** The one line look() carries: what is showing, where in it, and the last
 *  thing it said. Never a claim about pixels or sound — only what the
 *  captioner wrote down. */
export function describeCaptions(data) {
  const n = normalizeCaptions(data);
  if (!n.ok) return 'a screen (malformed captions declaration)';
  const { captions } = n;
  const showing = captions.title ? `showing ${captions.title}` : 'showing something uncaptioned by title';
  const last = captions.window[captions.window.length - 1];
  if (!last) return `a screen, ${showing}, nothing captioned yet`;
  const line = last.speaker ? `${last.speaker}: ${last.text}` : last.text;
  return `a screen, ${showing}, ${clock(captions.mediaTime ?? last.t1)}, last line: ${line}`;
}

/** The `captions` detail level: the rolling window, oldest first, one line
 *  each, at most `lines` of them (default: all of the window). */
export function captionsDetail(data, lines = CAPTIONS_MAX_LINES) {
  const n = normalizeCaptions(data);
  if (!n.ok) return [];
  const w = n.captions.window.slice(-Math.max(0, lines));
  return w.map((c) => `[${clock(c.t0)}–${clock(c.t1)}] ${c.speaker ? `${c.speaker}: ` : ''}${c.text}`);
}
