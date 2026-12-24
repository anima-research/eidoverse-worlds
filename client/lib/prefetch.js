import { negotiate } from '../../shared/ktx2.js';
import { bus, CONFIG, report } from './base.js';
import { whenBooted } from './boot.js';
import { whenCalm } from './render/governor.js';
import { demandState, listLibrary, ktx2Capable, ktx2KeyReady } from './assets.js';
import { standaloneUA } from './xr/xr-layer-choice.js';

/** Phones, headsets, small memory and metered links don't get the background download; ?prefetch=1 asks for it anyway. */
export function prefetchSkip({ userAgent: ua = '', deviceMemory: gb = 8, connection: c } = globalThis.navigator ?? {}, coarse = globalThis.matchMedia?.('(pointer: coarse)')?.matches ?? false) {
  if (c?.saveData || c?.type === 'cellular' || /2g|3g/.test(c?.effectiveType ?? '')) return 'metered or slow connection';
  if (gb <= 4) return 'little memory';
  if (coarse || standaloneUA(ua) || /iPhone|iPad|iPod|Mobi/i.test(ua)) return 'phone or headset';
  return null;
}

const QUIET_MS = 1500;
const SESSION_CAP = 600e6;
const QUOTA_FLOOR = 300e6;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let abortNow = null;
bus.on('demand', () => abortNow?.());

const stats = { queued: 0, fetched: 0, bytes: 0, skipped: 0, preempted: 0, done: false, skipReason: null };
globalThis.__ewPrefetch = stats;

async function quietWindow() {
  for (;;) {
    const { active, last } = demandState();
    const since = performance.now() - last;
    if (!active && since >= QUIET_MS) return;
    await sleep(active ? 350 : Math.max(100, QUIET_MS - since + 50));
  }
}

async function pull(url) {
  const ctl = new AbortController();
  let preempted = false;
  abortNow = () => { preempted = true; ctl.abort(); };
  try {
    const r = await fetch(url, { priority: 'low', signal: ctl.signal });
    if (!r.ok) throw new Error(`${r.status}`);
    if (!r.body) return 0;
    const reader = r.body.getReader();
    let got = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return got;
      got += value.length;
    }
  } catch (e) {
    if (preempted) { const err = new Error('preempted'); err.preempted = true; throw err; }
    throw e;
  } finally { abortNow = null; }
}

async function quotaTight() {
  try {
    const { usage = 0, quota = 0 } = (await navigator.storage?.estimate?.()) ?? {};
    return quota > 0 && quota - usage < QUOTA_FLOOR;
  } catch { return false; }
}

async function buildQueue() {
  const q = [];
  const seen = new Set();
  const key = ktx2Capable() ? await ktx2KeyReady : null;
  const push = (path, size = 0) => {
    let url = path.startsWith('/') ? path : `/library/${path}`;
    const bare = url.split('?')[0];
    if (key && (/\.(glb|vrm)$/.test(bare)
      || (/^\/library\/eidoverse\/assets\/(grass|sky|particle_textures)\//.test(bare) && /\.(png|jpe?g)$/i.test(bare)))) {
      url = negotiate(url, key);
    }
    if (!seen.has(url) && seen.add(url)) q.push({ url, size });
  };
  const roster = await fetch('/avatars').then((r) => r.json()).catch(() => []);
  for (const a of roster) push(a.path);
  const models = (await listLibrary('eidoverse/assets/models')) ?? [];
  for (const f of models) if (/_preview\.jpe?g$/i.test(f.path)) push(f.path, f.size);
  const store = (await listLibrary('store')) ?? [];
  const glbs = [...store, ...models.filter((f) => f.path.endsWith('.glb'))]
    .sort((a, b) => a.size - b.size);
  const clips = await fetch('/animations').then((r) => r.json()).catch(() => []);
  for (const c of clips) push(c.path, c.size);
  for (const f of glbs) push(f.path, f.size);
  for (const dir of ['eidoverse/assets/sky', 'eidoverse/assets/particle_textures'])
    for (const f of (await listLibrary(dir)) ?? []) push(f.path, f.size);
  return q;
}

export async function startPrefetch() {
  if (CONFIG.renderer) return;
  const param = CONFIG.params.get('prefetch');
  if (param === '0') return;
  const skip = param === '1' ? null : prefetchSkip();
  if (skip) { stats.skipReason = skip; console.log(`[prefetch] skipped (${skip})`); return; }
  await whenBooted();
  await whenCalm();
  await quietWindow();
  const queue = await buildQueue().catch((e) => { report('prefetch', e); return []; });
  if (!queue.length) return;
  stats.queued = queue.length;
  const listed = queue.reduce((s, f) => s + f.size, 0);
  console.log(`[prefetch] ${queue.length} assets queued (~${(listed / 1e6).toFixed(0)}MB listed)`);
  while (queue.length) {
    const midSkip = param === '1' ? null : prefetchSkip();
    if (midSkip) { stats.skipReason = midSkip; console.log(`[prefetch] stopped (${midSkip})`); break; }
    if (stats.bytes >= SESSION_CAP) { console.log('[prefetch] session cap reached'); break; }
    if (stats.fetched % 25 === 0 && (await quotaTight())) { console.log('[prefetch] storage quota tight — stopping'); break; }
    await quietWindow();
    try {
      stats.bytes += await pull(queue[0].url);
      stats.fetched++;
      queue.shift();
    } catch (e) {
      if (e.preempted) { stats.preempted++; continue; }
      stats.skipped++; queue.shift();
    }
  }
  stats.done = true;
  console.log(`[prefetch] done: ${stats.fetched} streamed (${(stats.bytes / 1e6).toFixed(1)}MB), `
    + `${stats.preempted} preemption(s), ${stats.skipped} skipped`);
}
