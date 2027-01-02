import { CONFIG, bus } from './base.js';
import { isWorldName } from '../../shared/world-name.js';

export const DEFAULT_FALLBACK_WORLD = 'commons';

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

export function popstateTarget(state, search, initialWorld) {
  return state?.world || new URLSearchParams(search ?? '').get('world') || initialWorld || DEFAULT_FALLBACK_WORLD;
}

export function createWorldTravel(deps) {
  let travelling = false;
  let pendingPopstate = null;

  const currentWorld = () => deps.getWorld();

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
    if (!pushHistory && !pendingPopstate && currentWorld()) syncAddress(currentWorld(), { replace: true });
  }

  function handOffReconnect(target, pushHistory, message, reason) {
    deps.setWorld?.(target);
    if (!pushHistory) syncAddress(target, { replace: true });
    deps.prepareSpawn?.(null);
    deps.reconnect?.(target);
    deps.notify?.(message, 'warn');
    return { ok: false, reason, message, reconnecting: target };
  }

  async function travelTo(rawWorld, { spawn = null, pushHistory = true } = {}) {
    const world = String(rawWorld ?? '').trim();
    if (!isWorldName(world)) {
      restoreAddressIfPopstate(pushHistory);
      const message = `"${world}" is not a valid world name.`;
      deps.notify?.(message, 'warn');
      return { ok: false, reason: 'invalid-name', message };
    }
    if (travelling) {
      if (!pushHistory) {
        pendingPopstate = { world, spawn };
        return { ok: false, reason: 'queued', message: 'Pending navigation.' };
      }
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

      const origin = currentWorld();
      await depart();
      deps.prepareSpawn?.(spawn);
      const res = await deps.joinWorld(world, { skipRestore: Boolean(spawn) });
      if (res?.ok) {
        deps.setWorld?.(world);
        if (!pendingPopstate) syncAddress(world, { push: pushHistory, spawn });
        Promise.resolve(deps.afterArrival?.({ from: origin, to: world, spawn })).catch(() => {});
        return { ok: true, world, from: origin, spawn };
      }

      const home = origin && isWorldName(origin) ? origin : DEFAULT_FALLBACK_WORLD;
      if (!res?.refused) {
        return handOffReconnect(home, pushHistory, `Lost connection while moving to "${world}" — reconnecting to "${home}".`, res?.reason || 'disconnected');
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
        if (!back?.refused) {
          return handOffReconnect(home, pushHistory, `Lost connection while returning to "${home}" — reconnecting.`, back?.reason || 'disconnected');
        }
      }

      if (landed) {
        deps.setWorld?.(landed);
        syncAddress(landed, { replace: true });
        Promise.resolve(deps.afterArrival?.({ from: origin, to: landed, spawn: null, rollback: true })).catch(() => {});
        const message = `Couldn't enter "${world}" (${why}) — returned to "${landed}".`;
        deps.notify?.(message, 'warn');
        return { ok: false, reason: res?.reason || 'join-failed', message, rolledBackTo: landed };
      }

      return handOffReconnect(home, pushHistory, `Couldn't enter "${world}" (${why}) — reconnecting to "${home}".`, 'rollback-failed');
    } finally {
      travelling = false;
      if (pendingPopstate) {
        const next = deps.readPopstate?.() ?? pendingPopstate;
        pendingPopstate = null;
        if (next?.world && next.world !== currentWorld()) {
          void travelTo(next.world, { spawn: next.spawn ?? null, pushHistory: false });
        }
      }
    }
  }

  return { travelTo, syncAddress, busy: () => travelling };
}

let controller = null;
let notifyFn = null;
let popstateWired = false;

export function initWorldTravel(deps = {}) {
  notifyFn = deps.notify ?? null;
  const initialWorld = CONFIG.world;
  controller = createWorldTravel({
    getWorld: () => CONFIG.world,
    setWorld: (w) => { CONFIG.world = w; CONFIG.worldRemembered = false; },
    isJoined: () => false,
    isAuthed: () => !!CONFIG.authed,
    getToken: () => CONFIG.token || '',
    fetch: (...args) => globalThis.fetch(...args),
    history: globalThis.history,
    worldUrl: (w) => worldUrl(w, globalThis.location),
    setTitle: (t) => { if (typeof document !== 'undefined') document.title = t; },
    worldAboutName: () => null,
    joinWorld: async () => ({ ok: false, reason: 'unwired', text: 'World travel is not ready yet.', refused: true }),
    readPopstate: () => (typeof location !== 'undefined' && typeof history !== 'undefined'
      ? { world: popstateTarget(history.state, location.search, initialWorld), spawn: history.state?.spawn ?? null }
      : null),
    ...deps,
    afterArrival: (info) => {
      deps.afterArrival?.(info);
      bus.emit('world-traveled', info);
    },
  });
  if (typeof window === 'undefined' || popstateWired) return;
  popstateWired = true;
  bus.on('hydrated', () => {
    if (typeof document !== 'undefined') {
      document.title = worldTitle(CONFIG.world, deps.worldAboutName?.() ?? null);
    }
  });
  window.addEventListener('popstate', (ev) => {
    const target = popstateTarget(ev.state, location.search, initialWorld);
    if (!target || (target === CONFIG.world && !controller.busy())) return;
    void controller.travelTo(target, { spawn: ev.state?.spawn ?? null, pushHistory: false });
  });
}

export const travelTo = (world, opts) => (controller
  ? controller.travelTo(world, opts)
  : Promise.resolve({ ok: false, reason: 'unwired', message: 'World travel is not ready yet.' }));

export async function copyWorldLink(world = CONFIG.world) {
  const link = `${location.origin}/?world=${encodeURIComponent(world)}`;
  try {
    await navigator.clipboard?.writeText?.(link);
    notifyFn?.(`Copied link to "${world}"`, 'info');
    return { ok: true, link };
  } catch {
    notifyFn?.(link, 'info');
    return { ok: false, link };
  }
}
