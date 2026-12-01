export const versionReady = fetch('/version', { cache: 'no-store' })
  .then((r) => (r.ok ? r.json() : null)).catch(() => null);
