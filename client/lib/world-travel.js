import { CONFIG, bus } from './base.js';
import { isWorldName } from '../../shared/world-name.js';

export const DEFAULT_FALLBACK_WORLD = 'commons';
export const DEFAULT_MAX_INPLACE_HOPS = 50;

export function worldUrl(world, loc = globalThis.location) {
  const base = loc?.href ?? 'http://localhost/';
  const u = new URL(base);
  u.searchParams.set('world', world);
  return u.toString();
}

export function worldTitle(world, aboutName = null) {
  const label = typeof aboutName === 'string' && aboutName.trim() ? aboutName.trim() : world;
  return label ? `${label} — eidoverse` : 'eidoverse-worlds';
}

export function accessRefusalMessage(world, status, data) {
  const why = data?.why || data?.error || data?.reason;
  if (typeof why === 'string' && why.trim()) return why.trim();
  if (status === 404) return `No accessible world named "${world}".`;
  if (status === 401) return `Sign in or provide a join key to enter "${world}".`;
  if (data?.you === 'watch') return `You may watch "${world}", but you don't have permission to enter it.`;
  return `You can't enter "${world}".`;
}

export function createWorldTravel(deps) {
  let travelling = false;
  let hops = 0;

  const currentWorld = () => deps.getWorld();
  const maxHops = () => deps.maxHops ?? DEFAULT_MAX_INPLACE_HOPS;

  async function checkAccess(world) {
    const asGuest = !deps.isAuthed();
    const qs = `world=${encodeURIComponent(world)}${asGuest ? '&guest=1' : ''}`;
    const token = deps.getToken();
    const headers = token ? { authorization: `Bearer ${token}` } : {};
    let res;
    try {
      res = await deps.fetch(`/access?${qs}`, { credentials: 'same-origin', headers });
    } catch {
      return { ok: false, reason: 'network', message: `Couldn't check access to "${world}" — check your connection.` };
    }
    let data = null;
    try { data = await res.json(); } catch { }
    if (res.ok && data?.you === 'enter') return { ok: true, data };
    return {
      ok: false,
      reason: data?.state || data?.you || String(res.status),
      message: accessRefusalMessage(world, res.status, data),
      data,
    };
  }

  function syncAddress(world, { push = false, replace = false, spawn = null } = {}) {
    const url = deps.worldUrl(world);
    const stateObj = { world, ...(spawn ? { spawn } : {}) };
    try {
      if (push) deps.history?.pushState?.(stateObj, '', url);
      else if (replace) deps.history?.replaceState?.(stateObj, '', url);
    } catch { }
    deps.setTitle?.(worldTitle(world, deps.worldAboutName?.()));
  }

  async function depart() {
    await Promise.resolve(deps.closeVoice?.()).catch(() => {});
    try { deps.stopMove?.(); } catch { }
    try { deps.dismount?.(); } catch { }
    try { deps.releaseHolds?.(); } catch { }
    try { deps.clearEdit?.(); } catch { }
    try { deps.clearReach?.(); } catch { }
  }

  function restoreAddressIfPopstate(pushHistory) {
    if (!pushHistory && currentWorld()) syncAddress(currentWorld(), { replace: true });
  }

  async function travelTo(rawWorld, { spawn = null, pushHistory = true, replaceHistory = false, noReload = false } = {}) {
    const world = String(rawWorld ?? '').trim();
    if (!isWorldName(world)) {
      restoreAddressIfPopstate(pushHistory);
      const message = `"${world}" is not a valid world name.`;
      deps.notify?.(message, 'warn');
      return { ok: false, reason: 'invalid-name', message };
    }
    if (travelling) {
      restoreAddressIfPopstate(pushHistory);
      const message = 'Already travelling to another world.';
      deps.notify?.(message, 'info');
      return { ok: false, reason: 'busy', message };
    }
    if (world === currentWorld() && deps.isJoined() && !spawn) {
      return { ok: true, world, already: true };
    }

    travelling = true;
    try {
      const access = await checkAccess(world);
      if (!access.ok) {
        restoreAddressIfPopstate(pushHistory);
        deps.notify?.(access.message, 'warn');
        return { ok: false, reason: access.reason, message: access.message, refused: access.data ?? null };
      }

      const inVR = !!deps.isPresenting?.();
      if (!inVR && !noReload && hops >= maxHops() && typeof deps.navigate === 'function') {
        deps.navigate(deps.worldUrl(world));
        return { ok: true, world, reloaded: true };
      }

      const origin = currentWorld();
      await depart();
      deps.prepareSpawn?.(spawn);
      const res = await deps.joinWorld(world, { skipRestore: Boolean(spawn) });
      if (res?.ok) {
        hops++;
        deps.setWorld?.(world);
        syncAddress(world, { push: pushHistory && !replaceHistory, replace: replaceHistory, spawn });
        Promise.resolve(deps.afterArrival?.({ from: origin, to: world, spawn })).catch(() => {});
        return { ok: true, world, from: origin, spawn };
      }

      const why = res?.text || res?.reason || 'the world refused the join';
      const fallbacks = [];
      if (origin && origin !== world && isWorldName(origin)) fallbacks.push(origin);
      if (DEFAULT_FALLBACK_WORLD !== world && !fallbacks.includes(DEFAULT_FALLBACK_WORLD)) {
        fallbacks.push(DEFAULT_FALLBACK_WORLD);
      }

      let landed = null;
      for (const fb of fallbacks) {
        deps.prepareSpawn?.(null);
        const back = await deps.joinWorld(fb, { skipRestore: false });
        if (back?.ok) { landed = fb; break; }
      }

      if (landed) {
        deps.setWorld?.(landed);
        syncAddress(landed, { replace: true });
        Promise.resolve(deps.afterArrival?.({ from: origin, to: landed, spawn: null, rollback: true })).catch(() => {});
        const message = `Couldn't enter "${world}" (${why}) — returned to "${landed}".`;
        deps.notify?.(message, 'warn');
        return { ok: false, reason: res?.reason || 'join-failed', message, rolledBackTo: landed };
      }

      const message = `Couldn't enter "${world}" (${why}), and couldn't return to "${origin || DEFAULT_FALLBACK_WORLD}".`;
      deps.notify?.(message, 'warn');
      return { ok: false, reason: 'rollback-failed', message };
    } finally {
      travelling = false;
    }
  }

  return {
    travelTo,
    checkAccess,
    syncAddress,
    isTravelling: () => travelling,
    hopCount: () => hops,
  };
}

let hooks = {
  isJoined: () => false,
  worldAboutName: () => null,
  joinWorld: async () => ({ ok: false, reason: 'unwired', text: 'World travel is not ready yet.' }),
  closeVoice: null,
  stopMove: null,
  dismount: null,
  releaseHolds: null,
  clearEdit: null,
  clearReach: null,
  isPresenting: () => false,
  prepareSpawn: null,
  afterArrival: null,
  notify: null,
};

const controller = createWorldTravel({
  getWorld: () => CONFIG.world,
  setWorld: (w) => { CONFIG.world = w; CONFIG.worldRemembered = false; },
  isJoined: () => !!hooks.isJoined?.(),
  isAuthed: () => !!CONFIG.authed,
  getToken: () => CONFIG.token || '',
  fetch: (...args) => globalThis.fetch(...args),
  history: globalThis.history,
  worldUrl: (w) => worldUrl(w, globalThis.location),
  setTitle: (t) => { if (typeof document !== 'undefined') document.title = t; },
  worldAboutName: () => hooks.worldAboutName?.() ?? null,
  navigate: (url) => { globalThis.location?.assign?.(url); },
  joinWorld: (w, opts) => hooks.joinWorld(w, opts),
  closeVoice: () => hooks.closeVoice?.(),
  stopMove: () => hooks.stopMove?.(),
  dismount: () => hooks.dismount?.(),
  releaseHolds: () => hooks.releaseHolds?.(),
  clearEdit: () => hooks.clearEdit?.(),
  clearReach: () => hooks.clearReach?.(),
  isPresenting: () => !!hooks.isPresenting?.(),
  prepareSpawn: (s) => hooks.prepareSpawn?.(s),
  afterArrival: (info) => {
    hooks.afterArrival?.(info);
    bus.emit('world-traveled', info);
  },
  notify: (msg, kind) => hooks.notify?.(msg, kind),
});

let popstateWired = false;

export function initWorldTravel(nextHooks = {}) {
  hooks = { ...hooks, ...nextHooks };
  if (typeof window === 'undefined' || popstateWired) return;
  popstateWired = true;
  if (CONFIG.world && isWorldName(CONFIG.world)) {
    controller.syncAddress(CONFIG.world, { replace: true });
  }
  bus.on('hydrated', () => {
    if (typeof document !== 'undefined') {
      document.title = worldTitle(CONFIG.world, hooks.worldAboutName?.() ?? null);
    }
  });
  window.addEventListener('popstate', (ev) => {
    const target = ev.state?.world || new URLSearchParams(location.search).get('world') || DEFAULT_FALLBACK_WORLD;
    if (!target || target === CONFIG.world) return;
    void controller.travelTo(target, { spawn: ev.state?.spawn ?? null, pushHistory: false });
  });
}

export const travelTo = (world, opts) => controller.travelTo(world, opts);
export const checkWorldAccess = (world) => controller.checkAccess(world);
export const isTravelling = () => controller.isTravelling();
export const hopCount = () => controller.hopCount();

export async function copyWorldLink(world = CONFIG.world) {
  const link = `${location.origin}/?world=${encodeURIComponent(world)}`;
  try {
    await navigator.clipboard?.writeText?.(link);
    hooks.notify?.(`Copied link to "${world}"`, 'info');
    return { ok: true, link };
  } catch {
    hooks.notify?.(link, 'info');
    return { ok: false, link };
  }
}
