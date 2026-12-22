const RETRY_MS = 5000;
export function makeConsentSync({ table, send, toast, on, later = (fn) => setTimeout(fn, RETRY_MS), enabled = () => true, held = () => {}, gone = () => {}, landed = () => {} }) {
  let failing = false, retryArmed = false;
  // ONE sync in flight: changes made while it runs collapse into a single follow-up that reads the latest table, so a
  // burst of changes stays under the server's per-connection message cap, which would refuse some sets.
  let running = null, again = false;
  function sync() {
    if (running) { again = true; return running; }
    running = (async () => { try { do { again = false; await syncOnce(); } while (again); } finally { running = null; } })();
    return running;
  }
  async function syncOnce() {
    if (!enabled()) return;
    const want = table();
    const failed = (e) => ({ ok: false, refused: { reason: String(e?.message ?? e) } });
    const read = await send('consent', {}).then((r) => r, failed);
    const noteHeld = (t, world) => { try { held(t, world); } catch { } };
    const results = [];
    if (!read?.ok || !read.table) results.push(['your consent, read back', read?.ok ? { ok: false, refused: { reason: 'the authority sent no table' } } : read]);
    else {
      const authority = read.table, gates = {}; noteHeld(authority, read.world);
      const mark = (op, id, gate = null) => { try { landed(op, id, gate); } catch { } };
      const reopens = (g) => want[g] === false || typeof authority[g] !== 'boolean' || (want.opened ?? []).includes(g);
      for (const g of ['move', 'touch']) if (typeof want[g] === 'boolean' && authority[g] !== want[g] && reopens(g)) gates[g] = want[g];
      if (typeof want.space === 'number' && authority.space !== want.space) gates.space = want.space;
      for (const g of want.opened ?? []) if (authority[g] === want[g]) mark('gate', g);
      if (Object.keys(gates).length) { const r = await send('consent', gates).then((r) => r, failed); results.push([Object.entries(gates).map(([g, v]) => (g === 'space' ? `space ${v} m` : `${g} ${v ? 'on' : 'off'}`)).join(', '), r]); if (r?.ok) for (const g of Object.keys(gates)) if (g === 'move' || g === 'touch') mark('gate', g); }
      const has = (list, id) => Array.isArray(authority[list]) && authority[list].includes(id);
      const hasAny = (id) => has('allow', id) || has('block', id) || !!(authority.people && authority.people[id] && (authority.people[id].move || authority.people[id].touch));
      const hasGate = (id, g) => (authority.people && authority.people[id] ? (authority.people[id][g] ?? null) : (has('block', id) ? 'block' : has('allow', id) ? 'allow' : null));
      for (const list of ['allow', 'block']) for (const id of want[list]) { if (has(list, id)) { mark(list, id); continue; }
        const r = await send('consent', { [list]: id }).then((r) => r, failed);
        if (r?.refused?.code === 'gone') gone(id); else { results.push([`${list} one person`, r]); if (r?.ok) mark(list, id); } }
      for (const id of want.unlist ?? []) { if (want.allow.includes(id) || want.block.includes(id)) continue;
        if (!hasAny(id)) { mark('unlist', id); continue; }
        const r = await send('consent', { unlist: id }).then((r) => r, failed); results.push(['unlist one person', r]); if (r?.ok) mark('unlist', id); }
      for (const id of want.unallow ?? []) { if (want.allow.includes(id) || want.block.includes(id)) continue;
        if (!has('allow', id) && !['move', 'touch'].some((g) => hasGate(id, g) === 'allow')) { mark('unallow', id); continue; }
        const r = await send('consent', { unlist: id }).then((r) => r, failed); results.push(['unlist one person', r]); if (r?.ok) mark('unallow', id); }
      for (const { op, id, gate } of want.ops ?? []) {
        const cur = hasGate(id, gate);
        if (op === 'unlist') {
          if (cur === null) { mark('unlist', id, gate); continue; }
          const r = await send('consent', { unlist: id, gate }).then((r) => r, failed);
          results.push([`unlist one person (${gate})`, r]); if (r?.ok) mark('unlist', id, gate);
        } else {
          if (cur === op) { mark(op, id, gate); continue; }
          const r = await send('consent', { [op]: id, gate }).then((r) => r, failed);
          if (r?.refused?.code === 'gone') gone(id); else { results.push([`${op} one person (${gate})`, r]); if (r?.ok) mark(op, id, gate); }
        }
      }
    }
    const bad = results.find(([, r]) => !r?.ok);
    if (!bad) { failing = false; return; }
    const [what, r] = bad;
    if (!failing) toast(`your body's consent (${what}) didn't reach the world — ${r?.refused?.reason ?? 'no reply'}. Sending it again shortly, and on the next arrival`, 'warn', 8000);
    failing = true;
    if (!retryArmed) { retryArmed = true; later(() => { retryArmed = false; if (failing) sync(); }); }
  }
  on('hydrated', sync);
  return { sync, failing: () => failing };
}
