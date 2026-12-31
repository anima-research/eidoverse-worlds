// External ws:// or http:// TTS endpoint (same protocol as headless harness).
// Cannot use window.speechSynthesis: it cannot route to an AudioNode/MediaStream/Blob (WICG/speech-api#69).

import { setTtsSource } from './tts.js';
import { report } from '../base.js';
import { openVoiceSocket, reachVoiceProgram } from './voice-program.js';

/** Point the mouth at a ws:// or http:// synthesizer (the same ws protocol a headless harness uses). */
export async function setEndpointVoice(url, label) {
  const isWs = /^wss?:/.test(url);
  if (isWs) {
    const ws = await openVoiceSocket(url);
    if (!ws) return false;
    const pending = new Map();
    let nextId = 1;
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.type !== 'synth-result') return;
      const r = pending.get(m.id); if (!r) return;
      pending.delete(m.id);
      if (!m.pcm) return r({ pcm: new Int16Array(0), sampleRate: 22050 });
      const bin = atob(m.pcm), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      r({ pcm: new Int16Array(bytes.buffer), sampleRate: m.sampleRate || 22050 });
    };
    ws.onclose = () => { for (const [, r] of pending) r({ pcm: new Int16Array(0), sampleRate: 22050 }); pending.clear(); };
    setTtsSource((text) => new Promise((resolve) => {
      if (ws.readyState !== 1) return resolve({ pcm: new Int16Array(0), sampleRate: 22050 });
      const id = nextId++;
      pending.set(id, resolve);
      ws.send(JSON.stringify({ type: 'synth', id, text }));
      setTimeout(() => { if (pending.delete(id)) resolve({ pcm: new Int16Array(0), sampleRate: 22050 }); }, 15000);
    }), label || `endpoint: ${url}`);
    return true;
  }

  const probe = await reachVoiceProgram(url, () => fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'test' }),
  }).catch(() => null));
  if (!probe?.ok) return false;
  const { audioContext } = await import('./audio-ctx.js');
  const ctx = audioContext();
  setTtsSource(async (text) => {
    try {
      const res = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      const buf = await ctx.decodeAudioData(await res.arrayBuffer());
      const f32 = buf.getChannelData(0);
      const pcm = new Int16Array(f32.length);
      for (let i = 0; i < f32.length; i++) pcm[i] = Math.max(-1, Math.min(1, f32[i])) * 32767;
      return { pcm, sampleRate: buf.sampleRate };
    } catch (e) { report('tts endpoint', e); return { pcm: new Int16Array(0), sampleRate: 22050 }; }
  }, label || `endpoint: ${new URL(url).host}`);
  return true;
}
