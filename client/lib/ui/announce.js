// announce.js — the page's one spoken line: what a screen reader is told without moving. Everything that says something
// on screen (hints, toasts, chat, loading) says it here once, in a polite region that never interrupts.
import { CONFIG } from '../base.js';

/** How long a said line stays in the page, how many are said in one BUSY_MS, before the rest are only counted. */
const KEEP_MS = 20_000, BUSY_MS = 5000, BUSY_MAX = 6;
let region = null;
const lastSaid = new Map();   // words -> when
let recent = [], missed = 0, missedT = null;

function put(text) {
  if (!region?.isConnected) {
    region = document.createElement('div'); region.id = 'said'; region.className = 'sr-only'; region.setAttribute('aria-live', 'polite');
    document.body.append(region);
  }
  const line = document.createElement('div'); line.textContent = text; region.append(line);
  setTimeout(() => line.remove(), KEEP_MS);
}

/** Say `text`. again: how long the same words stay said (numbers in them don't count as new words). sure: said however
 *  busy it is (your name, the answer to what you did); anything else past BUSY_MAX lines in BUSY_MS is counted, and the count said once. */
export function announce(text, { again = 0, sure = false } = {}) {
  text = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!text || typeof document === 'undefined' || CONFIG.renderer) return;
  const now = Date.now(), key = again ? text.replace(/\d+/g, '#') : text;
  if (now - (lastSaid.get(key) ?? -Infinity) < again) return;
  lastSaid.set(key, now); if (lastSaid.size > 200) lastSaid.delete(lastSaid.keys().next().value);
  recent = recent.filter((t) => now - t < BUSY_MS);
  if (recent.length < BUSY_MAX || sure) { recent.push(now); put(text); return; }
  missed++; clearTimeout(missedT);
  missedT = setTimeout(() => { put(`${missed} more line${missed === 1 ? '' : 's'}, in chat or on screen.`); missed = 0; }, BUSY_MS);
}
