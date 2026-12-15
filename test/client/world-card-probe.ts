// gate: lane=browser
// world-card-probe — Create ▸ Environment and the Hierarchy's environment rows open the world's card for that component
// (333-cm bug a5), and both scroll its header into view (a5 and G2-067 below).
// RO (#161): someone without build rights opens the Hierarchy and the Inspector read-only, and nothing in them writes.
// A real browser against an owned world.
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/world-card-probe.ts
//
// Mutations (must go red): in client/lib/edit/panels.js fold key `sky` instead of `c:sky` in openWorldCard or in the
// 'wsel' case; or scroll by the old `[data-group=…]` selector; or drop the scroll from openWorldCard (G2-067).
import { scratchBench, mkCheck } from '../harness/harness.ts';
import { tryUntil } from '../gate/wait.ts';
import { READ_VERBS } from '../../shared/protocol/authority/reads.js';

const { evalJson, boot, pageErrors, cleanup, die, BASE } = await scratchBench('world-card', { worlds: ['wcard'], owner: 'editbot', serverEnv: { TRUST_NAMES: '1' } });
const { check, tally } = mkCheck();
const becomes = async (expr: string, ms = 8000) => !!(await tryUntil(expr.slice(0, 80), () => evalJson(expr), { ms, step: 100 }));
const E = `import('/lib/edit/panels.js')`;
const skyOpen = () => evalJson(`${E}.then((m) => m.editPanelsDebug().inspFields().find((f) => f.t === 'group' && f.k === 'c:sky')?.open ?? null)`);
const shut = async () => { if (await skyOpen()) await evalJson(`${E}.then((m) => { m.editPanelsDebug().inspDo('fold', 'c:sky'); return true; })`); return (await skyOpen()) === false; };

let gpuNote = '';
try {
  const booted = await boot(`${BASE}/?name=editbot&world=wcard`, { splashBypass: false, ms: 60_000 });
  check('client boots', booted);
  if (!booted) await die(1, 'the client did not boot');
  // B until build mode shows (a press before the editor is wired does nothing; a second press after it would leave it)
  const inBuild = `[...document.querySelectorAll('.frame.edit')].some((f) => getComputedStyle(f).display !== 'none')`;
  check('build mode', !!(await tryUntil('build mode', async () => (await evalJson(inBuild)) || (await evalJson(`dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyB' })), false`)), { ms: 20_000, step: 1500 })));
  await evalJson(`${E}.then((m) => { m.editPanelsDebug().hierDo('wsel'); return true; })`);
  check('setup: the world is selected and its Sky card shows', await becomes(`${E}.then((m) => m.editPanelsDebug().worldSel === true)`) && (await skyOpen()) !== null, String(await skyOpen()));

  check('setup: the Sky card folded shut', await shut());
  await evalJson(`${E}.then((m) => { m.openWorldCard('sky'); return true; })`);
  check('a5 Create ▸ Environment ▸ Sky opens the folded Sky card', (await skyOpen()) === true, String(await skyOpen()));

  check('setup: the Sky card folded shut again', await shut());
  const HEADS = `[...document.querySelectorAll('[data-frame="inspector"] .sp-group')].map((b) => b.textContent)`;
  check('setup: the Inspector has painted the world\'s Sky card header', await becomes(`${HEADS}.some((t) => /^[▸▾]\\s*Sky/.test(t))`, 20_000), JSON.stringify(await evalJson(HEADS)));
  await evalJson(`window.__scrolled = []; const o = Element.prototype.scrollIntoView; Element.prototype.scrollIntoView = function (...a) { __scrolled.push(this.textContent); return o?.apply(this, a); }; true`);
  await evalJson(`${E}.then((m) => { m.editPanelsDebug().hierDo('wsel', 'env:sky'); return true; })`);
  check('a5 the Hierarchy Sky row opens the folded Sky card', (await skyOpen()) === true, String(await skyOpen()));
  check('a5 …and scrolls the Sky card header into view', await becomes(`window.__scrolled.some((t) => /^[▸▾]\\s*Sky/.test(t))`, 3000), JSON.stringify(await evalJson(`({ scrolled: window.__scrolled, build: ${inBuild}, heads: ${HEADS} })`)));
  check('setup: the Sky card folded shut a third time', await shut());
  await evalJson(`window.__scrolled = []; true`);
  await evalJson(`${E}.then((m) => { m.openWorldCard('sky'); return true; })`);
  check('G2-067 Create ▸ Environment ▸ Sky scrolls the Sky card header into view too', await becomes(`window.__scrolled.some((t) => /^[▸▾]\\s*Sky/.test(t))`, 3000), JSON.stringify(await evalJson(`window.__scrolled`)));
  gpuNote = await pageErrors(check, 'no page errors');

  // RO (#161) someone without build rights opens the Hierarchy and the Inspector read-only: B (the wrench) shows both,
  // every field in them is greyed, and nothing they offer sends a write. Mutations (must go red): toggleBuildMode
  // straight to setBuildMode (RO1); drop readOnlyFields from panels.js fieldsOf (RO2); drop either viewRefused line (RO3).
  // Read-only follows rights (build.js mayEdit), not the way the panels were opened.
  const made = await evalJson(`import('/lib/net.js').then((m) => m.sendRequest('create', { id: '$crate', components: { transform: { pos: [2, 0, 3], q: [0, 0, 0, 1], scale: [1, 1, 1] }, mesh: { shape: 'box', size: [1, 1, 1] }, sound: { src: 'store/audio/0123456789abcdef.mp3', playing: false }, label: 'crate' } }))`);
  const crate = made?.ids?.$crate;
  const shelf = (await evalJson(`import('/lib/net.js').then((m) => m.sendRequest('create', { id: '$shelf', components: { transform: { pos: [-2, 0, 3], q: [0, 0, 0, 1], scale: [1, 1, 1] }, mesh: { shape: 'box', size: [1, 1, 1] }, label: 'shelf' } }))`))?.ids?.$shelf;   // RO5's other thing
  const basic = await evalJson(`import('/lib/net.js').then((m) => m.sendRequest('set', { id: '@world', component: 'default-role', value: { role: 'basic' } }))`);
  check('(setup) RO the owner makes a crate, and newcomers basic', made?.ok === true && !!crate && !!shelf && basic?.ok === true, JSON.stringify({ made, basic }));
  await evalJson(`localStorage.clear(), true`);   // the owner's open panels are remembered per browser; the guest starts clean
  const guestBooted = await boot(`${BASE}/?name=guest&world=wcard`, { splashBypass: false, ms: 60_000 });
  check('(setup) RO a guest, with the basic role, boots', guestBooted
    && await becomes(`import('/lib/net.js').then((m) => Array.isArray(m.net.myRights?.permissions) && !m.net.myRights.permissions.includes('build') && !!m.replica.st?.entities?.['${crate}'])`, 20_000),
    JSON.stringify({ guestBooted, rights: await evalJson(`import('/lib/net.js').then((m) => ({ r: m.net.myRights ?? null, has: !!m.replica.st?.entities?.['${crate}'] }))`) }));
  const SHOWN = `[...document.querySelectorAll('.frame.edit')].filter((f) => getComputedStyle(f).display !== 'none').map((f) => f.dataset.frame).sort().join(',')`;
  // B until the panels show (a press before the editor is wired does nothing; a second press after it would close them)
  check('RO1 the guest\'s B opens the Hierarchy and the Inspector, and not builder mode', !!(await tryUntil('view', async () => (await evalJson(`${SHOWN} === 'hierarchy,inspector'`)) || (await evalJson(`dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyB' })), false`)), { ms: 20_000, step: 1500 }))
    && await evalJson(`import('/lib/edit/build.js').then((b) => !b.isBuilding())`), JSON.stringify(await evalJson(SHOWN)));
  await evalJson(`${E}.then((m) => { m.editPanelsDebug().hierDo('sel', '${crate}'); return true; })`);
  // every control on screen in both panels: greyed, but for the filter box, the view Options, folding, the row menus (find
  // only), the id, the JSON view's toggle, your own eye and its show-all, and mute for me
  const LIVE = `[...document.querySelectorAll('[data-frame="hierarchy"] .schema-scroll, [data-frame="inspector"] .schema-scroll')].flatMap((p) => [...p.querySelectorAll('input, textarea, select, button')])
    .filter((x) => !x.disabled && x.getClientRects().length && !x.closest('.sp-handle, .sp-mine') && !/sp-disc|sp-eye|sp-group|sp-ctxbtn|sp-json-tog/.test(x.className) && !/^Options|hidden in your view/.test(x.textContent) && !/mute for me/.test(x.closest('.sp-row')?.textContent ?? '') && !(x.matches('input[type=text], input:not([type])') && /filter/.test(x.placeholder ?? '')))
    .map((x) => x.outerHTML.slice(0, 90))`;
  const painted = `[...document.querySelectorAll('[data-frame="inspector"] input')].some((x) => x.value === 'crate')`;   // not vacuous: the crate's card is up
  check('RO2 …the Inspector shows the crate, and no control in either panel can change anything', await becomes(`${painted} && ${LIVE}.length === 0`, 10_000), JSON.stringify(await evalJson(`({ painted: ${painted}, live: ${LIVE} })`)));
  // every action the panels' fields name (and the ones the tree's rows make), fired at the dispatch with the crate's id or
  // a value: the socket sees no write. Control: the same recorder sees the rename a closed view would send.
  await evalJson(`import('/lib/net.js').then((m) => { window.__writes = []; const real = m.net.ws.send.bind(m.net.ws); const reads = new Set(${JSON.stringify(Object.keys(READ_VERBS))});
    m.net.ws.send = (x) => { const q = JSON.parse(x); if ((q.type === 'request' && !reads.has(q.verb)) || q.type === 'drag' || String(q.type).startsWith('world-')) window.__writes.push(q.verb ?? q.type); return real(x); }; return true; })`);
  const keys = await evalJson(`${E}.then(async (m) => { const D = m.editPanelsDebug(); const ks = (fs) => fs.flatMap((f) => [f.k, ...(f.items ?? []).map((i) => i.k), ...(f.actions ?? []).map((a) => a.k),
    ...(f.rows ?? []).flatMap((r) => [...(r.menu ?? []).map((i) => i.k), ...(r.actions ?? []).map((a) => a.k)])]).filter(Boolean);
    const L = (await import('/lib/edit/viewonly.js')).lookKeys();   // the allow-list's every entry too, on the card or not
    return { h: [...new Set([...L.hierarchy, ...ks(D.hierFields()), ...D.hierFields().flatMap((f) => (f.menu ?? []).map((i) => i.k)), 'rename', 'drop', 'enable', 'lock', 'remove', 'duplicate', 'attach', 'detach', 'hide', 'off'])], i: [...new Set([...L.inspector, ...ks(D.inspFields())])] }; })`);
  // control: the recorder sees a write. The page is lent the build right for one rename (the world refuses it), then not
  const lent = await evalJson(`Promise.all([import('/lib/net.js'), ${E}]).then(([n, m]) => { const was = n.net.myRights; n.net.myRights = { ...was, permissions: ['build'] };
    m.editPanelsDebug().hierDo('sel', '${crate}'); m.editPanelsDebug().hierDo('rename', '${crate}', { value: 'box' }); n.net.myRights = was; return window.__writes.splice(0); })`);
  await evalJson(`${E}.then(async (m) => { const D = m.editPanelsDebug(); D.hierDo('sel', '${crate}');
    for (const k of ${JSON.stringify(keys.h)}) { if (k === 'step' || k === 'wsel') continue; try { D.hierDo(k, k === 'drop' ? { id: '${crate}', onto: null } : '${crate}'); } catch { } D.hierDo('sel', '${crate}'); }
    for (const k of ${JSON.stringify(keys.i)}) { for (const v of [undefined, 1, true, 'x']) { try { D.inspDo(k, v); } catch { } } D.hierDo('sel', '${crate}'); }
    await (await import('/lib/net.js')).sendRequest('inspect', { id: '${crate}' }); return true; })`);   // a round trip after: a write sent before it shows by then
  check(`RO3 …and none of the ${keys.h.length + keys.i.length} actions the panels offer sends a write (the recorder saw the lent rename: ${lent.join(',')})`,
    lent.length > 0 && (await evalJson(`window.__writes.length`)) === 0 && keys.i.length > 10, JSON.stringify({ writes: await evalJson(`window.__writes`), keys }));
  // RO4 build rights that end while building (a demotion; a guest's B before a slow join's rights said no) close builder
  // mode and leave the two panels open, read-only. Mutation: drop build.js's 'your-rights' listener.
  const demoted = await evalJson(`Promise.all([import('/lib/net.js'), import('/lib/edit/build.js'), import('/lib/base.js')]).then(([n, b, base]) => { const was = n.net.myRights;
    n.net.myRights = { ...was, permissions: ['build'] }; b.setBuildMode(true, { quiet: true }); const entered = b.isBuilding();
    n.net.myRights = was; base.bus.emit('your-rights', was); return { entered, building: b.isBuilding() }; })`);
  check('RO4 rights that end while building close builder mode, and the Hierarchy and the Inspector stay open read-only',
    demoted.entered && !demoted.building && await becomes(`${SHOWN} === 'hierarchy,inspector'`) && await becomes(`${LIVE}.length === 0`), JSON.stringify({ demoted, shown: await evalJson(SHOWN), live: await evalJson(LIVE) }));
  // RO5 a parent pick armed while the page held build rights must not complete once they end. Mutation: drop both the
  // 'your-rights' clear and the readOnly() return in panels.js's selection handler (either one alone holds).
  const picked = await evalJson(`Promise.all([import('/lib/net.js'), ${E}, import('/lib/base.js')]).then(async ([n, m, base]) => { const was = n.net.myRights; window.__writes.splice(0);
    n.net.myRights = { ...was, permissions: ['build'] }; m.editPanelsDebug().hierDo('sel', '${crate}'); m.editPanelsDebug().hierDo('attach', '${crate}'); const armed = m.editPanelsDebug().arming;
    n.net.myRights = was; base.bus.emit('your-rights', was); m.editPanelsDebug().hierDo('sel', '${shelf}');
    await n.sendRequest('inspect', { id: '${crate}' }); return { armed, writes: window.__writes.splice(0) }; })`);
  check('RO5 a parent pick armed before build rights ended does nothing when a row is picked after', picked.armed === crate && picked.writes.length === 0, JSON.stringify(picked));
  // RO6 VR paints the same read-only fields: the Hierarchy and the Inspector open on the read-only note. Mutation: register
  // the XR panels with raw p.fields.
  const xrf = await evalJson(`import('/lib/xr/xrpanels.js').then((x) => { const f = x.xrPanelsDebug().fields; return { h: f.hierarchy?.[0], i: f.inspector?.[0] }; })`);
  check('RO6 in VR, the Hierarchy and the Inspector are read-only too', xrf.h === 'viewonly' && xrf.i === 'viewonly', JSON.stringify(xrf));
  gpuNote = await pageErrors(check, 'no page errors (the guest)');
} finally {
  console.log(`\n${tally.passed} passed, ${tally.failed} failed${gpuNote}`);
  await cleanup(tally.failed ? 1 : 0);
}
process.exit(tally.failed ? 1 : 0);
