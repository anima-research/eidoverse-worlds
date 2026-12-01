const load = async (p) => { try { await import(p); } catch (e) { console.warn(`[voice] engine ${p} unavailable:`, e?.message || e); } };

await Promise.all([
  load('./engine-piper.js'),
]);
