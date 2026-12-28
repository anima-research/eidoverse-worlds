import { statusChip, clearStatusChip } from '../ui/status-chips.js';

const HERE = /^(localhost|127\.\d+\.\d+\.\d+)$/;
const CHIP = 'voice-program';

/** What this browser says about reaching a program on this computer, or null: it doesn't ask, or the page or program isn't
 *  the kind it asks about. Chrome asks for WebSockets since 147 (https://developer.mozilla.org/docs/Web/Security/Defenses/Local_network_access). */
async function permission() {
  if (HERE.test(location.hostname)) return null;
  try { return await navigator.permissions.query({ name: 'loopback-network' }); } catch { return null; }
}

/** Reach a voice program with `open(ms)`, which gives up after ms and answers falsy. While the browser may be asking the
 *  person, that is a minute, and the page says why it's asked. */
export async function reachVoiceProgram(url, open) {
  if (!HERE.test(new URL(url).hostname)) return open(4000);
  clearStatusChip(CHIP);
  const p = await permission(), asks = p?.state === 'prompt';
  if (asks) statusChip({ id: CHIP, label: 'Your browser is asking', title: 'Your browser is asking about your voice program', open: true,
    body: 'You chose a voice from a program on this computer. Your browser asks you before a page may reach a program here. If you want that voice, allow it. This page waits for a minute.' });
  let got = await open(p && p.state !== 'granted' ? 60_000 : 4000);
  // Chrome connects before it asks, and a program can drop that connection while the person reads: after a yes, once more
  if (!got && asks && p.state === 'granted') got = await open(4000);
  clearStatusChip(CHIP);
  if (!got && p && p.state !== 'granted') statusChip({ id: CHIP, level: 'err', label: 'No voice yet', title: 'This page can’t reach your voice program', open: true,
    body: p.state === 'denied' ? 'Your browser doesn’t let this page reach programs on this computer. You can change that in its settings for this site, next to the address. Then choose the voice again, or reload the page.'
      : 'If your browser asked and you haven’t answered, choose the voice again, or reload the page, and it asks again. If it didn’t ask, check that the program is running.' });
  return got;
}

/** An open WebSocket to a voice program, or null. */
export const openVoiceSocket = (url) => reachVoiceProgram(url, (ms) => new Promise((resolve) => {
  let s; try { s = new WebSocket(url); } catch { return resolve(null); }
  const t = setTimeout(() => { s.onopen = s.onerror = null; try { s.close(); } catch { } resolve(null); }, ms);   // a late yes opens nothing behind the person's back
  s.onopen = () => { clearTimeout(t); resolve(s); };
  s.onerror = () => { clearTimeout(t); resolve(null); };
}));
