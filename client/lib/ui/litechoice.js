export function chooseClient(lite) {
  const u = new URL(location.href);
  u.searchParams.delete('lite');
  let saved = false;
  try {
    localStorage.setItem('ew-lite', lite ? '1' : '0');
    saved = localStorage.getItem('ew-lite') === (lite ? '1' : '0');
    if (!lite) {
      const q = new URLSearchParams(location.search);
      localStorage.removeItem(globalThis.__ewTripKey?.(q) ?? 'ew-boot-attempt');
      localStorage.removeItem(globalThis.__ewRetryKey?.(q) ?? 'ew-boot-retried');
    }
  } catch { }
  if (!saved) u.searchParams.set('lite', lite ? '1' : '0');
  location.assign(u);
}
