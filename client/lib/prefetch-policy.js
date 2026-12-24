// Pure gate deciding whether the background library prefetcher (client/lib/prefetch.js) may crawl
// server-wide avatars, clips, and store GLBs/VRMs (up to SESSION_CAP = 600 MB).
// Kept pure (no DOM/WebGPU/Three imports) so test/client/prefetch-test.ts verifies every branch directly.
import { standaloneUA } from './xr/xr-layer-choice.js';

export const LOW_MEMORY_GB = 4;
export const NARROW_VIEWPORT_PX = 900;
const SLOW_EFFECTIVE_TYPES = new Set(['slow-2g', '2g', '3g']);
const MOBILE_UA = /iPhone|iPad|iPod|Mobi/i;

/**
 * Why background library prefetch should be skipped for this environment, or null when allowed.
 * @param {{
 *   renderer?: boolean,
 *   param?: string | null,
 *   connection?: { saveData?: boolean, type?: string, effectiveType?: string } | null,
 *   deviceMemory?: number | null,
 *   userAgent?: string,
 *   coarsePointer?: boolean,
 *   viewportWidth?: number | null,
 * }} [env]
 * @returns {string | null}
 */
export function prefetchSkipReason(env = {}) {
  if (!env || typeof env !== 'object') return null;
  if (env.renderer) return 'renderer';
  if (env.param === '0') return 'param';
  if (env.param === '1') return null;

  const conn = env.connection;
  if (conn && typeof conn === 'object') {
    if (conn.saveData === true) return 'save-data';
    if (String(conn.type || '').toLowerCase() === 'cellular') return 'cellular';
    if (SLOW_EFFECTIVE_TYPES.has(String(conn.effectiveType || '').toLowerCase())) return 'slow-connection';
  }

  if (typeof env.deviceMemory === 'number' && Number.isFinite(env.deviceMemory)
      && env.deviceMemory > 0 && env.deviceMemory <= LOW_MEMORY_GB) {
    return 'low-memory';
  }

  const ua = String(env.userAgent || '');
  if (standaloneUA(ua)) return 'standalone-ua';
  if (MOBILE_UA.test(ua)) return 'mobile-ua';

  if (env.coarsePointer === true) return 'coarse-pointer';

  if (typeof env.viewportWidth === 'number' && Number.isFinite(env.viewportWidth)
      && env.viewportWidth > 0 && env.viewportWidth <= NARROW_VIEWPORT_PX) {
    return 'narrow-viewport';
  }

  return null;
}

/** True when background library prefetch must be skipped. */
export const shouldSkipPrefetch = (env) => prefetchSkipReason(env) !== null;

/** True when background library prefetch is allowed. */
export const prefetchAllowed = (env) => prefetchSkipReason(env) === null;

/** Safely snapshot the live browser/device/network signals for prefetchSkipReason. */
export function gatherPrefetchEnv({
  renderer = false,
  param = null,
  nav = globalThis.navigator,
  win = globalThis,
} = {}) {
  const out = {
    renderer: Boolean(renderer),
    param: param ?? null,
    connection: null,
    deviceMemory: null,
    userAgent: '',
    coarsePointer: false,
    viewportWidth: null,
  };
  try {
    const conn = nav?.connection;
    if (conn && typeof conn === 'object') {
      out.connection = {
        saveData: conn.saveData === true,
        type: typeof conn.type === 'string' ? conn.type : '',
        effectiveType: typeof conn.effectiveType === 'string' ? conn.effectiveType : '',
      };
    }
  } catch { /* restricted navigator.connection */ }
  try {
    if (typeof nav?.deviceMemory === 'number') out.deviceMemory = nav.deviceMemory;
  } catch { /* restricted deviceMemory */ }
  try {
    if (typeof nav?.userAgent === 'string') out.userAgent = nav.userAgent;
  } catch { /* restricted userAgent */ }
  try {
    out.coarsePointer = Boolean(win?.matchMedia?.('(pointer: coarse)')?.matches);
  } catch { /* headless / missing matchMedia */ }
  try {
    if (typeof win?.innerWidth === 'number') out.viewportWidth = win.innerWidth;
  } catch { /* restricted innerWidth */ }
  return out;
}
