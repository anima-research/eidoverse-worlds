// gate: lane=browser
// bun test/client/library-badge-probe.mjs — World › Build library cards show each model's optimization status
// (catalog.js optBadge over /library-models `opt`): refused/deferred/stale → ⚠ chip; a built LOD → 'LOD' chip; the
// chip's hover (title) lists every pass with its reason (a card with no chip, e.g. all passes pending, has no such list). Searches broadly so the page renders the server's real catalog, then
// checks every card against the JSON the route returned for the same query.
import { launchBrowser, ownedWorld, checker } from '../harness/probe-harness.mjs';
import { SKY_GUARD } from '../harness/sky-guard.mjs';
import { tryUntil, pause } from '../gate/wait.ts';
import { beyondGpuNoise } from '../harness/gpu-noise.ts';
const { check, done } = checker();
const world = await ownedWorld({});
let gpuNote = '';
const { browser, page } = await launchBrowser();
try {
  const pg = await page();
  const errs = []; pg.on('pageerror', (e) => errs.push(String(e)));
  // THE SKY GUARD, before any module reads localStorage: a cloudy sky bakes on the CPU in headless Chromium
  await pg.addInitScript(SKY_GUARD);
  // the real catalog has no stale/deferred entries today — without these the ⚠ rule for them would pass on an
  // EMPTY measurement. Append synthetic entries (stale, deferred, pending, built, refused; not not-needed or unsupported) to the real response.
  const SYN = [
    { path: 'store/syn-stale.glb', name: 'zz synthetic stale', preview: null, opt: { min: { state: 'built', reason: null }, ktx2: { state: 'built', reason: null }, lod: { state: 'stale', reason: 'not smaller (1 -> 2)' } } },
    { path: 'store/syn-deferred.glb', name: 'zz synthetic deferred', preview: null, opt: { min: { state: 'built', reason: null }, ktx2: { state: 'deferred', reason: 'no ktx encoder on this host' }, lod: { state: 'pending', reason: null } } },
    { path: 'store/syn-pending.glb', name: 'zz synthetic pending', preview: null, opt: { min: { state: 'pending', reason: null }, ktx2: { state: 'pending', reason: null }, lod: { state: 'pending', reason: null } } },
    // built + refused too: a catalog with no LOD variants (a fresh worktree's assets/opt) otherwise leaves the LOD chip untested
    { path: 'store/syn-lodbuilt.glb', name: 'zz synthetic lod built', preview: null, opt: { min: { state: 'built', reason: null }, ktx2: { state: 'built', reason: null }, lod: { state: 'built', reason: 'permissive: collapsed across UV seams' } } },
    { path: 'eidoverse/assets/models/syn-overlay-only.glb', name: 'zz synthetic overlay only', preview: null, rebuildable: false, opt: { ktx2: { state: 'refused', reason: 'encoder failed' }, lod: { state: 'pending', reason: null } } },
    { path: 'store/syn-refused.glb', name: 'zz synthetic refused', preview: null, opt: { min: { state: 'built', reason: null }, ktx2: { state: 'refused', reason: 'encoder failed' }, lod: { state: 'refused', reason: 'not smaller (9 -> 9)' } } },
  ];
  // the real answer is fetched from here, with the page's own headers (cdp-pw's route has no playwright route.fetch():
  // a handler that called it threw, the request was never answered, and the page's search hung until the 420 s timeout)
  await pg.route('**/library-models?**', async (route) => {
    const res = await fetch(route.request().url(), { headers: route.request().headers() }); const j = await res.json();
    await route.fulfill({ status: res.status, body: JSON.stringify([...j, ...SYN]), contentType: 'application/json' });
  });
  // the ↻ chip's POST is intercepted — the probe must never rebuild anything real — and recorded
  const rebuilds = [];
  await pg.route('**/rebuild?**', async (route) => {
    rebuilds.push({ method: route.request().method(), url: route.request().url(), auth: route.request().headers()['authorization'] ?? '' });
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, queued: ['ktx2', 'lod'] }) });
  });
  await pg.goto(`${world.origin}/?world=staging&name=badgeprobe&key=${world.key}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await pg.waitForFunction(() => globalThis.__ewEngineUp && document.querySelector('#sec-build-tab'), null, { timeout: 60000 });
  // the page's own state, waited on from here (no fixed sleeps): `what` names it in a timeout
  const pw = (what, fn, arg, ms = 6000) => tryUntil(what, () => pg.evaluate(fn, arg), { ms });
  // the panel's OPENING cards (the starters, before any search) carry status too
  await pg.evaluate(() => document.querySelector('#sec-build-tab').click());
  await pw('the opening cards carry a rank pill', () => !!document.querySelector('#sec-build .grid .card .opt-rank'));
  await pg.evaluate(() => {
    globalThis.__opening = [...document.querySelectorAll('#sec-build .grid .card')].map((c) => ({ name: c.querySelector('span')?.textContent, rank: c.querySelector('.opt-rank')?.dataset.rank ?? null }));
    document.querySelector('#sec-build-tab').click(); document.querySelector('#sec-build-tab').click();
  });
  await pw('the build search box', () => !!document.querySelector('#sec-build input[type=search]'));
  // the empty box: the curated starters, carrying the catalog's rank like any search result (Greptile #207)
  const want0 = await pg.evaluate(async () => {
    const { starterModels } = await import('./lib/edit/catalog.js');
    const stems = starterModels().map((m) => m.path.split('/').pop().replace(/\.glb$/, '').toLowerCase());
    const sj = await (await fetch(`/library-models?q=${encodeURIComponent(stems.join(' '))}`)).json();
    return starterModels().map((m) => [m.name, sj.find((h) => h.path === m.path)?.perf?.rank ?? null]);
  });
  const starterRanks = () => pg.evaluate(() => [...document.querySelectorAll('#sec-build .grid .card')].map((c) => [c.querySelector('span')?.textContent, c.querySelector('.opt-rank')?.dataset.rank ?? null]));
  const rated0 = want0.filter(([, v]) => v != null).length;
  await tryUntil('every rated starter shows its rank', async () => (await starterRanks()).filter(([, rk]) => rk != null).length >= rated0, { ms: 6000 });
  const starters = { got: await starterRanks(), want: want0 };
  const Q = 'glb';   // every filename-scored entry matches; store entries match on their manifest names or not at all
  const json = await pg.evaluate(async (Q) => { const input = document.querySelector('#sec-build input[type=search]');
    input.value = Q; input.dispatchEvent(new Event('input'));
    return (await fetch(`/library-models?q=${Q}`)).json(); }, Q);
  await pw('the search paints a card for every entry', (n) => document.querySelectorAll('#sec-build .grid .card').length >= n, json.length);
  const cards = await pg.evaluate(() => [...document.querySelectorAll('#sec-build .grid .card')].map((c) => ({ name: c.querySelector('span')?.textContent, cardTitle: c.title,
      // tooltips live on the pill (perf + status) and the chips (status) — the hover text is theirs, not the card's
      title: [c.querySelector('.opt-rank')?.title, ...[...c.querySelectorAll('.opt-chip')].map((x) => x.title)].filter(Boolean).join('\n'), chip: [...c.querySelectorAll('.opt-chip')].map((x) => x.textContent).join('') || null,
      rank: c.querySelector('.opt-rank')?.dataset.rank ?? null,
      // measured against the PICTURE: the row sits on the image's bottom-right, clear of its top label strip and the name
      box: (() => { const im = c.querySelector('.pv img, .pv > div')?.getBoundingClientRect(), row = c.querySelector('.opt-row')?.getBoundingClientRect();
        return row && im ? { bottom: +(im.bottom - row.bottom).toFixed(1), right: +(im.right - row.right).toFixed(1), topHalf: row.top < im.top + im.height / 2, below: row.bottom > im.bottom } : null; })(),
      gaps: (() => { const els = [...c.querySelectorAll('.opt-row > *')].map((e) => e.getBoundingClientRect()); return els.slice(1).map((e, i) => +(e.left - els[i].right).toFixed(1)); })() })));
  // ↻ on the stale synthetic card: its own click must never reach the card (the card's click holds a placement ghost)
  await pg.evaluate(() => {
    const stale = [...document.querySelectorAll('#sec-build .grid .card')].find((c) => c.querySelector('span')?.textContent === 'zz synthetic stale');
    globalThis.__reb = { cardClicked: 0, toasts: [], chip: stale?.querySelector('.opt-rebuild') ?? null };
    if (stale) stale.onclick = () => { globalThis.__reb.cardClicked++; };
    globalThis.__reb.mo = new MutationObserver(() => { for (const t of document.querySelectorAll('.toast, #toast, [class*=toast]')) globalThis.__reb.toasts.push(t.textContent); });
    globalThis.__reb.mo.observe(document.body, { childList: true, subtree: true, characterData: true });
    globalThis.__reb.chip?.click();
  });
  // the chip says … while it asks, then ↻ again; the toast that says what is rebuilding is the thing waited for
  await pw('↻ comes back and a toast says what is rebuilding', () => globalThis.__reb.chip?.textContent === '↻' && globalThis.__reb.toasts.some((t) => /rebuild/.test(t)), undefined, 5000);
  const reb = await pg.evaluate(async () => {
    const { chip, toasts, cardClicked } = globalThis.__reb; globalThis.__reb.mo.disconnect();
    const plain = [...document.querySelectorAll('#sec-build .grid .card')].find((c) => !c.querySelector('.opt-chip') && c.querySelector('.opt-rebuild'));
    const { CONFIG } = await import('./lib/base.js');
    return { present: !!chip, cardClicked, staleOpacity: chip?.style.opacity, plainOpacity: plain?.querySelector('.opt-rebuild')?.style.opacity,
      everyCard: [...document.querySelectorAll('#sec-build .grid .card')].every((c) => !!c.querySelector('.opt-rebuild') !== (c.querySelector('span')?.textContent === 'zz synthetic overlay only')),
      overlayHasNone: (() => { const c = [...document.querySelectorAll('#sec-build .grid .card')].find((c) => c.querySelector('span')?.textContent === 'zz synthetic overlay only'); return !!c && !c.querySelector('.opt-rebuild'); })(),
      token: CONFIG.token ?? '', tip: chip?.title ?? null, toast: toasts.find((t) => /rebuild/.test(t)) ?? null, after: chip?.textContent };
  });
  const r = { json, cards, reb, starters, opening: await pg.evaluate(() => globalThis.__opening) };
  // by INDEX, not name: display names truncate at 48 chars and two library files share one (paint keeps order)
  let mism = [];
  const counts = { warn: 0, lod: 0, none: 0 };
  for (const [i, h] of r.json.entries()) {
    const c = r.cards[i]; if (!c || c.name !== h.name) { mism.push(`card ${i} is ${c?.name} want ${h.name}`); continue; }
    const bad = Object.values(h.opt).some((v) => ['refused', 'deferred', 'stale'].includes(v.state));
    const want = ((h.opt.lod?.state === 'built' ? 'LOD' : '') + (bad ? '⚠' : '')) || null;
    if (h.perf && c.rank !== String(h.perf.rank)) mism.push(`${h.name}: rank pill ${c.rank} want ${h.perf.rank}`);
    if (h.perf && !c.title.includes(`perf if loaded (${h.perf.servedAs}): ${h.perf.rankName}`)) mism.push(`${h.name}: hover lacks the rank`);
    if (h.perfOriginal && !c.title.includes(`original upload: ${h.perfOriginal.rankName}`)) mism.push(`${h.name}: hover lacks the original's rank`);
    if (c.box && (c.box.bottom < 4 || c.box.right < 4 || c.box.topHalf || c.box.below)) mism.push(`${h.name}: corner row inset ${JSON.stringify(c.box)}`);
    if (c.gaps.some((g) => g < 3)) mism.push(`${h.name}: chips touch (gaps ${c.gaps})`);
    if (c.chip !== want) mism.push(`${h.name}: chip ${c.chip} want ${want}`);
    counts[bad ? 'warn' : want === 'LOD' ? 'lod' : 'none']++;
    for (const v of Object.values(h.opt)) if (v.reason && !c.title.includes(v.reason)) mism.push(`${h.name}: hover lacks "${v.reason}"`);
  }
  console.log(`  ${r.json.length} entries, ${r.cards.length} cards; chips ⚠ ${counts.warn}, LOD ${counts.lod}, none ${counts.none}`);
  { const w = new Map(r.starters.want), rated = [...w.values()].filter((v) => v != null).length;
    const bad = r.starters.got.filter(([n, rk]) => w.has(n) && String(w.get(n) ?? null) !== String(rk ?? null));
    check(`the starter view (empty box) carries the catalog's rank on each starter (${rated} rated of ${w.size})`, rated > 0 && bad.length === 0 && r.starters.got.length === w.size, { bad, got: r.starters.got }); }
  check('the page rendered every catalog entry for the query', r.cards.length === r.json.length && r.json.length > 10, `${r.cards.length} vs ${r.json.length}`);
  check('…in the catalog\'s order: card i is entry i (a card out of place skips every check below for it)', mism.filter((m) => /^card \d+ is /.test(m)).length === 0, mism.filter((m) => /^card \d+ is /.test(m)).slice(0, 3));
  check('each card\'s chip matches its status (⚠ refused/deferred/stale; LOD when built; else none)', mism.filter((m) => /chip/.test(m)).length === 0, mism.filter((m) => /chip/.test(m)).slice(0, 3));
  check('every reason the server gave is in the card\'s hover', mism.filter((m) => /hover/.test(m)).length === 0, mism.filter((m) => /hover/.test(m)).slice(0, 3));
  check('rank pill on every card with a perf record, equal to the server\'s rank, and named in the hover', mism.filter((m) => /rank/.test(m)).length === 0 && r.json.filter((h) => h.perf).length > 10, mism.filter((m) => /rank/.test(m)).slice(0, 3));
  check('the row sits on the picture\'s bottom-right (≥4px in, lower half, not below it) and its chips are ≥3px apart', mism.filter((m) => /inset|touch/.test(m)).length === 0, mism.filter((m) => /inset|touch/.test(m)).slice(0, 3));
  // the REAL catalog's mix is data, not a property of the code: a worktree with no LOD variants has no LOD chips
  console.log(`   note: real-catalog chips (excluding synthetic) ⚠ ${r.json.filter((h) => !h.path.startsWith('store/syn-') && Object.values(h.opt).some((v) => ['refused', 'deferred', 'stale'].includes(v.state))).length}, LOD ${r.json.filter((h) => !h.path.startsWith('store/syn-') && h.opt.lod?.state === 'built').length}`);
  const syn = (n) => r.cards.find((c) => c.name === n);
  check('synthetic: stale → ⚠, deferred → ⚠, refused → ⚠, lod built → LOD, all-pending → no chip', syn('zz synthetic stale')?.chip === '⚠' && syn('zz synthetic deferred')?.chip === '⚠' && syn('zz synthetic refused')?.chip === '⚠' && syn('zz synthetic lod built')?.chip === 'LOD' && syn('zz synthetic pending')?.chip === null, ['stale', 'deferred', 'refused', 'lod built', 'pending'].map((k) => syn(`zz synthetic ${k}`)?.chip));
  // ONE tooltip at a time: card → its ↻ chip with the real mouse. While the chip's house tip shows, the card must hold no
  // native title (else Chrome paints it beside ours — owner, 09-24 22:29); after leaving, both titles are back.
  const cardSel = '#sec-build .grid .card:nth-child(1)';
  await pg.hover(cardSel, { position: { x: 20, y: 20 } });
  await pg.hover(`${cardSel} .opt-rebuild`);
  // read the moment the chip's house tip is up (its dwell, then the paint)
  const chipTip = (sel) => pg.evaluate((sel) => ({ cardTitle: document.querySelector(sel).getAttribute('title'), tip: document.querySelector('#tipchip.show')?.textContent ?? null }), sel);
  const onChip = (await tryUntil('the ↻ chip\'s tip shows', async () => { const o = await chipTip(cardSel); return o.tip ? o : null; }, { ms: 5000 })) ?? await chipTip(cardSel);
  await pg.mouse.move(5, 5);
  const titles = (sel) => pg.evaluate((sel) => ({ cardTitle: document.querySelector(sel).getAttribute('title'), chipTitle: document.querySelector(`${sel} .opt-rebuild`).getAttribute('title') }), sel);
  const after = (await tryUntil('both titles come back', async () => { const o = await titles(cardSel); return o.cardTitle ? o : null; }, { ms: 3000 })) ?? await titles(cardSel);
  console.log('   tooltip handoff:', JSON.stringify({ onChip, after }));
  check('hovering the ↻ chip shows ONLY its tip (the card holds no native title meanwhile)', onChip.cardTitle === null && /^rebuild GPU textures/.test(onChip.tip ?? ''), onChip);
  check('…and both titles come back on leave', !!after.cardTitle && /^rebuild/.test(after.chipTitle ?? ''), after);
  const firstClickPosts = rebuilds.slice();   // the ↻ check below is about the FIRST click (the section below clicks ↻ again)
  // a REAL mouse click on each chip of a card must not start a placement. A placement starts in the card's own click
  // handler (catalog.js: card.onclick → holdGhost), so the calls that reach it are counted, the handler still running.
  // Not a ghost read after a pause: the ghost waits for the model's load (4.8 s alone for the first card, 12-14), so a
  // chip click that DID start one still read "no ghost" at 400 ms.
  const countPlaceAsks = () => pg.evaluate(() => { globalThis.__placeAsks ??= 0;
    for (const c of document.querySelectorAll('#sec-build .grid .card')) if (!c.__counted) { const f = c.onclick; c.__counted = true; c.onclick = function (e) { globalThis.__placeAsks++; return f?.call(this, e); }; } });
  await countPlaceAsks();
  const placeAsks = () => pg.evaluate(() => { const n = globalThis.__placeAsks; globalThis.__placeAsks = 0; return n; });
  const chipClicks = {};
  for (const sel of ['.opt-rank', '.opt-chip', '.opt-rebuild']) {
    const card = await pg.evaluateHandle((s) => [...document.querySelectorAll('#sec-build .grid .card')].find((c) => c.querySelector(s)), sel);
    const el = await card.asElement()?.$(sel);
    if (!el) { chipClicks[sel] = 'absent'; continue; }
    await el.click();
    chipClicks[sel] = (await placeAsks()) > 0;
  }
  const focusAfterClick = await pg.evaluate(() => document.activeElement?.className ?? '');
  // the control: the card body's click reaches the handler, and that handler holds a ghost. The ghost is the real model's
  // load, whose time is the host's (4.8 s alone, 7.5 s at 6× CPU; over 15 s in a loaded 16-shard gate, 12-14): one deadline
  // sized for a load, not for a click
  // it holds one only for someone who may build (build.js holdGhost), so this guest wears a builder's rights for the click
  await pg.evaluate(async () => { const { net } = await import('./lib/net.js'); globalThis.__guest = net.myRights; net.myRights = { role: 'builder', permissions: ['build', 'inspect'] }; document.querySelector('#sec-build .grid .card span').click(); });
  const bodyAsks = await placeAsks();
  const bodyClick = bodyAsks === 1 && !!(await pw('a click on the card body holds a ghost (the model loads first)', async () => (await import('./lib/edit/build.js')).hasGhost(), undefined, 90000));
  await pg.evaluate(async () => { const b = await import('./lib/edit/build.js'); b.cancelGhost(); b.setBuildMode(false, { quiet: true }); (await import('./lib/net.js')).net.myRights = globalThis.__guest; });
  console.log('   chip clicks → placement?', JSON.stringify(chipClicks), '| card body → placement asks', bodyAsks, ', ghost?', bodyClick);
  check('a real click on the pill, a LOD/⚠ chip, or ↻ never starts a placement', Object.values(chipClicks).every((v) => v === false), chipClicks);
  check('…while a click on the card itself still does (the control)', bodyClick === true, bodyClick);
  check('a mouse click on ↻ leaves it unfocused (only Tab focuses it)', focusAfterClick !== 'opt-rebuild', focusAfterClick);
  // keyboard + touch: ↻ takes focus; Enter and Space each rebuild once and never place; its hit box is finger-sized
  const kb = {};
  {
    const chipSel = '.opt-rebuild';
    const card = await pg.evaluateHandle((s) => [...document.querySelectorAll('#sec-build .grid .card')].find((c) => c.querySelector(s)), chipSel);
    // the card-body control above held a ghost, which collapses the panels: open the Build panel again
    await pg.evaluate(() => { if (!document.querySelector('#sec-build .grid .card .opt-rebuild')?.offsetParent) document.querySelector('#sec-build-tab').click(); });
    await pw('the Build panel is open again', () => !!document.querySelector('#sec-build .grid .card .opt-rebuild')?.offsetParent);
    await pg.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));   // laid out before the hit test
    await countPlaceAsks(); await placeAsks();   // cards painted since are counted too
    const el = await card.asElement()?.$(chipSel);
    if (el) {
      // the HIT area, measured the way a pointer finds it: the extent around the drawn chip that still lands on the chip
      // in the middle of the panel's scroller first: a chip at the scroller's edge is clipped by it, and the measure then
      // read the drawn 18×12 chip alone (12-06, a red that came and went with where the grid was scrolled)
      await el.evaluate((c) => c.scrollIntoView({ block: 'center', inline: 'center' }));
      await pg.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      kb.size = await el.evaluate((c) => {
        const r = c.getBoundingClientRect(), cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2;
        const onChip = (x, y) => c.contains(document.elementFromPoint(x, y));
        let l = 0, rt = 0, t = 0, b = 0;
        while (l < 30 && onChip(r.left - l - 1, cy)) l++;
        while (rt < 30 && onChip(r.right + rt, cy)) rt++;
        while (t < 30 && onChip(cx, r.top - t - 1)) t++;
        while (b < 30 && onChip(cx, r.bottom + b)) b++;
        const left = document.elementFromPoint(r.left - l - 1, cy);
        const ctr = document.elementFromPoint(cx, cy);   // named in a red: what owns the chip's own centre
        return [Math.round(r.width + l + rt), Math.round(r.height + t + b), left?.className ?? '', c.contains(ctr) ? 'centre on the chip' : `centre on ${ctr?.tagName}.${ctr?.className}#${ctr?.id}`];
      });
      for (const key of ['Enter', ' ']) {
        const n0 = rebuilds.length;
        await el.focus();
        kb[`focused:${key}`] = await pg.evaluate(() => document.activeElement?.classList.contains('opt-rebuild'));
        await pg.keyboard.press(key === ' ' ? 'Space' : key);
        await tryUntil(`${key === ' ' ? 'Space' : key} sends a rebuild`, () => rebuilds.length > n0, { ms: 5000 });
        await pause('a second rebuild from the same key would be on its way by now', 300);
        kb[`posts:${key}`] = rebuilds.length - n0;
        kb[`ghost:${key}`] = (await placeAsks()) > 0;   // a placement asked for, not a ghost loaded (above)
      }
    }
  }
  console.log('   ↻ keyboard/size:', JSON.stringify(kb));
  check('↻ is keyboard-reachable: Enter and Space each send ONE rebuild and never start a placement',
    kb['focused:Enter'] && kb['focused: '] && kb['posts:Enter'] === 1 && kb['posts: '] === 1 && kb['ghost:Enter'] === false && kb['ghost: '] === false, kb);
  check('↻ hit area is at least 22×22 px (finger / laser), and does not cover the chip beside it', kb.size && kb.size[0] >= 22 && kb.size[1] >= 22 && !/opt-chip|opt-rank/.test(kb.size[2]), kb.size);
  const q = firstClickPosts[0] ? new URL(firstClickPosts[0].url).searchParams : null;
  console.log('   rebuild:', JSON.stringify({ ...r.reb, requests: rebuilds.length }));
  check('↻ on every card that can rebuild, none on an overlay-only model (it would 400); full strength with a warning, dim otherwise', r.reb.everyCard && r.reb.overlayHasNone && r.reb.staleOpacity === '1' && r.reb.plainOpacity === '0.55', r.reb);
  check('↻ click: ONE POST /rebuild with the card\'s path; the page\'s key as a Bearer header, never in the URL', firstClickPosts.length === 1 && firstClickPosts[0].method === 'POST'
    && q.get('path') === 'store/syn-stale.glb' && !q.has('token') && firstClickPosts[0].auth === `Bearer ${r.reb.token}`, rebuilds);
  check('↻ says what it does on hover (its own title, not the card\'s status list)', /^rebuild GPU textures \+ LOD/.test(r.reb.tip ?? ''), r.reb.tip);
  check('↻ click never reaches the card (no placement ghost)', r.reb.cardClicked === 0, r.reb.cardClicked);
  check('↻ click tells the person what is rebuilding, and the chip comes back', /GPU textures \+ LOD/.test(r.reb.toast ?? '') && r.reb.after === '↻', [r.reb.toast, r.reb.after]);
  console.log('   opening cards:', JSON.stringify(r.opening));
  check('the OPENING (starter) cards carry the rank pill too', r.opening.length >= 6 && r.opening.every((c) => c.rank != null), r.opening);
  check('card tooltip = just the model name; the numbers are on the pill', r.cards.every((c) => c.cardTitle && !/perf|tris|GPU textures/.test(c.cardTitle)), r.cards.slice(0, 2).map((c) => c.cardTitle));
  // files dropped on the page (edit/upload.js); this page is a guest, who can't build
  const sent = [];
  await pg.route('**/upload?**', async (route) => {
    const name = new URL(route.request().url()).searchParams.get('name'); sent.push(name);
    await route.fulfill(name === 'bad.glb' ? { status: 415, body: 'not a GLB container (glb/vrm)' } : { status: 200, contentType: 'application/json', body: JSON.stringify({ path: `store/${name}`, name }) });
  });
  const drag = (type, names) => pg.evaluate(([type, names]) => {
    const dataTransfer = new DataTransfer(); for (const n of names) dataTransfer.items.add(new File(['x'], n));
    document.body.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
    return !!document.querySelector('.drop-outline');
  }, [type, names]);
  const said = (re) => tryUntil(`a toast says ${re}`, () => pg.evaluate((s) => [...document.querySelectorAll('.toast')].map((t) => t.textContent).find((t) => new RegExp(s).test(t)) ?? null, re.source), { ms: 6000 });
  await drag('dragstart', ['card.png']); const inside = await drag('dragover', ['card.png']); await drag('dragend', []);
  const outside = await drag('dragover', ['chair.glb']);
  check('a file over the page brings the outline; something dragged from inside the page does not', outside === true && inside === false, { outside, inside });
  await drag('drop', ['chair.glb']);
  const no = await said(/chair\.glb: you can't build/);
  check('someone who can\'t build is told so before their model is sent, so nothing is left in the store', !!no && sent.length === 0, { no, sent });
  await drag('drop', ['claude.vrm']);
  const ask = await said(/already an avatar called "claude"/), before = [...sent];
  await pg.evaluate(() => [...document.querySelectorAll('.toast-act')].find((b) => b.textContent === 'Replace it')?.click());
  await tryUntil('the replacement is sent', () => sent.length > 0, { ms: 6000 });
  check('an avatar whose name is taken is sent only once "Replace it" is pressed', !!ask && before.length === 0 && sent.join() === 'claude.vrm', { ask, before, sent });
  await pg.evaluate(async () => { (await import('./lib/net.js')).net.myRights = { role: 'builder', permissions: ['build', 'inspect'], gen: false }; });
  await drag('drop', ['bad.glb', 'one.glb', 'two.glb']);
  const all = await said(/2 models uploaded/);
  check('one file the server refuses doesn\'t stop the rest, and its row has the server\'s words', /✗ bad\.glb: not a GLB container[^]*✓ one\.glb[^]*✓ two\.glb/.test(all ?? ''), { all, sent });
  // windows-latest's headless WebGPU drops the device; three's error scopes then reject: dropped only once the page says its device is gone (gpu-noise.ts)
  const { real, gpuGone, dropped, note } = await beyondGpuNoise(errs, (x) => pg.evaluate(x)); gpuNote = note;
  check('no page errors (beyond headless GPU noise)', real.length === 0, JSON.stringify({ gpuGone, dropped, real: real.slice(0, 2) }));
} catch (e) { check('probe ran', false, String(e).slice(0, 300)); }
finally { await browser.close(); await world.close(); }
done(gpuNote);
