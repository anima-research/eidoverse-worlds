import { setTtsSource, setTtsEnabled } from './tts.js';
import { openVoiceSocket } from './voice-program.js';

let ws = null, nextId = 1;
const pending = new Map();

async function connect(port) {
  ws = await openVoiceSocket(`ws://127.0.0.1:${port}`);
  if (!ws) return false;
  ws.send(JSON.stringify({ type: 'hello', name: 'voicesource', world: '' }));
  ws.onclose = () => {
    for (const [, r] of pending) r({ pcm: new Int16Array(0), sampleRate: 22050 });
    pending.clear();
    ws = null;
  };
  ws.onmessage = (ev) => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (m.type !== 'synth-result') return;
    const r = pending.get(m.id);
    if (!r) return;
    pending.delete(m.id);
    if (!m.pcm) return r({ pcm: new Int16Array(0), sampleRate: 22050 });
    const bin = atob(m.pcm);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    r({ pcm: new Int16Array(bytes.buffer), sampleRate: m.sampleRate || 22050 });
  };
  return true;
}

/** Register Piper as this body's voice. Returns false when no synthesizer is listening. */
export async function initPiperVoice({ port = 8927, name = 'piper' } = {}) {
  if (!(await connect(port))) return false;
  setTtsSource((text) => new Promise((resolve) => {
    if (!ws || ws.readyState !== 1) return resolve({ pcm: new Int16Array(0), sampleRate: 22050 });
    const id = nextId++;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ type: 'synth', id, text }));
    setTimeout(() => {
      if (pending.delete(id)) resolve({ pcm: new Int16Array(0), sampleRate: 22050 });
    }, 15000);
  }), name);
  setTtsEnabled(true);
  return true;
}
