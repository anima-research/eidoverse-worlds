const ABBREVS = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'mt', 'ft',
  'vs', 'etc', 'eg', 'e.g', 'ie', 'i.e', 'cf', 'ca', 'approx',
  'no', 'vol', 'fig', 'dept', 'est', 'min', 'max', 'misc',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
]);
const BOUNDARY = /[.!?…]+["'’”)\]»]*\s/g;
const SOFT = /(?:[,;:—–]["'’”)\]»]*\s)|(?:\s(?=(?:and|but|so|or|yet|because|which|while|though|although)\s))/g;
const FENCE = /```[\s\S]*?(?:```|$)|(^|\n) {0,3}(~{3,})(?!~)[^\n]*\n(?:[\s\S]*?\n)? {0,3}\2~*[ \t]*\r?(?=\n|$)/g;
const MIN_LEN = 20;
const SOFT_LEN = 90;
const SOFT_MIN = 35;

/** Text → what the larynx gets. Code in a ``` fence is dropped, up to its closing fence or the end of the text. A ~~~ fence
 *  is dropped only when its closing line has at least as many tildes. Tildes with no closing line are spoken, since people
 *  also type them in chat as waves. URLs become "link" (espeak spells
 *  them out) and [label](url) keeps its label; symbols espeak would name aloud become the pause
 *  they meant. Times (6:04) keep their colon. */
export function spokenForm(text) {
  return text
    .replace(FENCE, (_, lead) => `${lead ?? ''} `)
    .replace(/\[([^\]]{1,80})\]\((?:[^)]+)\)/g, '$1')
    .replace(/\bhttps?:\/\/\S+/gi, 'link')
    .replace(/[*_`#]+/g, '')
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u{FE0F}\u{200D}\u{20E3}\u{E0020}-\u{E007F}]/gu, '')
    .replace(/[→⇒↔▸▶◦‣·•]+/g, ', ')                            // glyphs espeak names aloud
    .replace(/(?:->|=>|::)+/g, ', ')
    .replace(/(?<=[a-zA-Z])[:](?=[a-zA-Z])/g, ', ')
    .replace(/\s[|~]+\s/g, ', ')
    .replace(/\s{2,}/g, ' ')
    .replace(/(?:, )+(?=, )/g, '')
    .trim();
}

function isRealBoundary(head) {
  const trimmed = head.replace(/\s+$/, '').replace(/[.!?…"')\]»]+$/, '');
  const last = trimmed.trim() ? trimmed.trim().split(/\s+/).pop() : '';
  if (ABBREVS.has(last.toLowerCase().replace(/\.+$/, ''))) return false;
  if (last.length === 1 && /[A-Z]/.test(last)) return false;
  return true;
}

function splitLong(sentence) {
  if (sentence.length <= SOFT_LEN) return [sentence];
  const chunks = [];
  let rest = sentence;
  while (rest.length > SOFT_LEN) {
    let best = null;
    SOFT.lastIndex = 0;
    let m;
    while ((m = SOFT.exec(rest))) {
      const end = m.index + m[0].length;
      if (end < SOFT_MIN) continue;
      if (rest.length - end < SOFT_MIN) break;
      best = m;
    }
    if (!best) break;
    const end = best.index + best[0].length;
    chunks.push(shapeContinuation(rest.slice(0, end).trim()));
    rest = rest.slice(end);
  }
  if (rest.trim()) chunks.push(rest.trim());
  return chunks;
}

const FIRST_MAX = 64;
const FIRST_MIN = 20;   // ...but never a comic stub (research: 20-25 floor for piper quality)

function fastFirst(chunk) {
  if (chunk.length <= FIRST_MAX) return [chunk];
  let cut = -1;
  SOFT.lastIndex = 0;
  let m;
  while ((m = SOFT.exec(chunk))) {
    const end = m.index + m[0].length;
    if (end < FIRST_MIN) continue;
    if (end > FIRST_MAX) break;
    cut = end;
  }
  if (cut < 0) {
    const sp = chunk.lastIndexOf(' ', FIRST_MAX);
    cut = sp > FIRST_MIN ? sp + 1 : -1;
  }
  if (cut < 0 || chunk.length - cut < FIRST_MIN) return [chunk];
  return [shapeContinuation(chunk.slice(0, cut).trim()), chunk.slice(cut).trim()];
}

/** A mid-sentence chunk ends in punctuation: a comma is added unless it already ends in one (, ; : — – . ! ? …).
 *  espeak renders the comma as a continuation rise, not a full stop. */
function shapeContinuation(chunk) {
  return /[,;:—–.!?…]$/.test(chunk) ? chunk : chunk + ',';
}

/** A complete utterance → synthesis-sized spoken chunks (none for a pictographic-emoji-only utterance). */
export function ttsChunks(text) {
  const spoken = spokenForm(text);
  if (!spoken) return [];
  const sentences = [];
  let pos = 0;
  BOUNDARY.lastIndex = 0;
  let m;
  while ((m = BOUNDARY.exec(spoken))) {
    const end = m.index + m[0].length;
    if (!isRealBoundary(spoken.slice(pos, end))) continue;
    sentences.push(spoken.slice(pos, end).trim());
    pos = end;
  }
  if (spoken.slice(pos).trim()) sentences.push(spoken.slice(pos).trim());
  const glued = [];
  for (const s of sentences) {
    if (glued.length && glued[glued.length - 1].length < MIN_LEN) glued[glued.length - 1] += ' ' + s;
    else glued.push(s);
  }
  const chunks = glued.flatMap(splitLong);
  if (!chunks.length) return chunks;
  return [...fastFirst(chunks[0]), ...chunks.slice(1)];
}
