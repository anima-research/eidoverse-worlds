export function chooseClient(lite) {
  const u = new URL(location.href);
  u.searchParams.delete('lite');
  let saved = false;
  try {
    localStorage.setItem('ew-lite', lite ? '1' : '0');
    saved = localStorage.getItem('ew-lite') === (lite ? '1' : '0');
    if (!lite) {
      const q = new URLSearchParams(location.search);
      globalThis.__ewTripDisarmed = true;
      if (typeof globalThis.__ewTripDisarm === 'function') globalThis.__ewTripDisarm();
      // Explicit user choice to try 3D resets any stale crash/retry flags for this world too.
      localStorage.removeItem(globalThis.__ewTripKey?.(q) ?? 'ew-boot-attempt');
      localStorage.removeItem(globalThis.__ewRetryKey?.(q) ?? 'ew-boot-retried');
    }
  } catch { }
  if (!saved) u.searchParams.set('lite', lite ? '1' : '0');
  location.assign(u);
}

/** core.js, when 3D won't start in this browser: load the page again as the lite client, which says so. False where that
 *  can't be done (the link asked for 3D, a renderer page, no storage to carry the news): the caller then says it. */
export function noGpuToLite() {
  const q = new URLSearchParams(location.search);
  if (q.has('lite') || q.has('renderer')) return false;
  try { sessionStorage.setItem('ew-no-gpu', '1'); if (sessionStorage.getItem('ew-no-gpu') !== '1') return false; } catch { return false; }
  location.reload();
  return true;
}
