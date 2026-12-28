import { state, onWorldChange } from '../state.js';
import { logChat } from '../ui/chat.js';

/** Put the pre-existing room context on screen. Safe to call more than once: the chat log dedupes by seq, and
 *  every entry here carries its real seq. */
export function replayRecentChat() {
  for (const m of state.st?.recentChat ?? []) {
    logChat(m.actor, m.text, '', { replay: true, seq: m.seq, ts: m.ts, ...(typeof m.lang === 'string' && m.lang ? { lang: m.lang } : {}) });
  }
}

/** Subscribe the replay to hydration. Install before the socket is adopted: the snapshot can already be in the
 *  early socket's buffer, and a consumer registered after the drain never sees it. */
export function initRecentChat() {
  onWorldChange((ev) => { if (ev.type === 'hydrated') replayRecentChat(); });
}
