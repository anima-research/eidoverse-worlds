// lock-strength-test — the Hierarchy row's padlock word is the strength of the lock the thing holds now.
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/lock-strength-test.ts
import { scratchBench, mkCheck } from '../harness/harness.ts';
import { pagedEval } from '../harness/idalias.ts';
import { pageWaiter, tryUntil } from '../gate/wait.ts';
import { helloOf } from '../../shared/protocol/hello.js';

const WORLD = 'locks';
const { cdp, evalJson: evalRaw, cleanup, die, BASE } = await scratchBench('lock-strength', { worlds: [WORLD], owner: 'editbot', serverEnv: { TRUST_NAMES: '1', ACT_RATE: '1000' } });
const evalJson = pagedEval(evalRaw, ['crate', 'chest']);
const { check, tally } = mkCheck();
const waitFor = pageWaiter(evalJson, 20000);
const rowOf = (id: string) => `import('/lib/edit/panels.js').then((E) => E.editPanelsDebug().hierFields().flatMap((f) => f.rows ?? []).find((r) => r.id === '${id}') ?? null)`;
const word = (id: string, w: string) => waitFor(`${rowOf(id)}.then((r) => r?.lockLevel === ${JSON.stringify(w)})`);
const ask = (verb: string, args: string) => evalJson(`import('/lib/net.js').then((m) => m.sendRequest('${verb}', ${args}))`);
const folded = (expr: string) => waitFor(`import('/lib/net.js').then((m) => { const e = m.replica.st.entities; return ${expr}; })`);

let ws: WebSocket | null = null;
try {
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__errs = []; addEventListener('error', (e) => __errs.push('error: ' + e.message));` });
  await cdp.send('Page.navigate', { url: `${BASE}/?name=editbot&world=${WORLD}` });
  const secs = (await tryUntil('the client boots', async () => { const n = (await evalJson(`document.querySelectorAll('.sec').length`).catch(() => 0)) ?? 0; return n >= 4 ? n : 0; }, { ms: 60000 })) ?? 0;
  check('client boots', secs >= 4, `${secs} sections`);
  if (secs < 4) await die(1, 'the client did not boot');
  check('the fold is live', await waitFor(`import('/lib/net.js').then((m) => m.replica.active)`));

  const replies = new Map<string, (r: any) => void>();
  const bob = await new Promise<string>((res, rej) => {
    ws = new WebSocket(BASE.replace('http', 'ws') + '/ws');
    ws.onopen = () => ws!.send(JSON.stringify({ type: 'join', hello: helloOf(), world: WORLD, id: 'bob', avatar: '', replica: true }));
    ws.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); if (m.type === 'snapshot' && m.actor) res(m.actor); if (m.type === 'reply') replies.get(m.id)?.(m); };
    ws.onerror = rej; setTimeout(() => rej(new Error('bob never joined')), 15000);
  });
  const bobAsks = (verb: string, args: unknown) => new Promise<any>((res) => { const id = `bob-${Math.random()}`; replies.set(id, res); ws!.send(JSON.stringify({ type: 'request', id, verb, args })); });
  check('(setup) bob is made a builder', (await ask('set', `{ id: '@world', component: 'roles:${bob}', value: { role: 'builder' } }`))?.ok === true);
  check('(setup) the owner makes a crate and a chest', (await ask('create', `{ id: 'crate', components: { transform: { pos: [1, 0, 2], q: [0, 0, 0, 1], scale: [1, 1, 1] }, label: 'crate' } }`))?.ok === true
    && (await ask('create', `{ id: 'chest', components: { transform: { pos: [3, 0, 2], q: [0, 0, 0, 1], scale: [1, 1, 1] }, label: 'chest' } }`))?.ok === true);
  const crate = evalJson.ids.get('crate');

  // LS1 the owner's lock reads as the owner's
  await ask('set', `{ id: 'crate', component: 'lock', value: true }`);
  check('LS1 the owner locks the crate: its row says "owners only"', await word('crate', 'owners only'), JSON.stringify(await evalJson(rowOf('crate'))));
  await ask('delete', `{ id: 'crate', component: 'lock' }`);
  check('(setup) the owner lifts it', await folded(`!e['crate']?.c.lock`) && await waitFor(`${rowOf('crate')}.then((r) => !!r && r.lockLevel === undefined)`));
  // LS2 bob sets a new lock: a builder's
  const set = await bobAsks('set', { id: crate, component: 'lock', value: true });
  check('(setup) bob, a builder, locks it again', set?.ok === true && await folded(`!!e['crate']?.c.lock`), JSON.stringify(set));
  check('LS2 …and its row says "Builder and up", the new lock\'s strength, not the lifted lock\'s', await word('crate', 'Builder and up'), JSON.stringify(await evalJson(rowOf('crate'))));

  // LS3 a refused ask is asked again: the page's first inspect of the chest goes out naming nothing there, and is refused
  await evalJson(`import('/lib/net.js').then((m) => { window.__refused = 0; const real = m.net.ws.send.bind(m.net.ws); m.net.ws.send = (x) => { const r = JSON.parse(x);
    if (r.type === 'request' && r.verb === 'inspect' && r.args?.id === 'chest' && window.__refused === 0) { window.__refused++; r.args = { id: 'no-such-thing' }; return real(JSON.stringify(r)); } return real(x); }; return true; })`);
  await ask('set', `{ id: 'chest', component: 'lock', value: true }`);
  check('(setup) the chest\'s first ask is refused', await waitFor(`window.__refused === 1`) && await waitFor(`${rowOf('chest')}.then((r) => r?.lockLevel === 'Builder and up')`), JSON.stringify(await evalJson(rowOf('chest'))));
  check('LS3 …and is asked again: the row comes to say "owners only"', await word('chest', 'owners only'), JSON.stringify(await evalJson(rowOf('chest'))));
  // LS4 (#291) the Console frame's scripts list tells a roster read the world never answered from a world with no scripts
  await evalJson(`import('/lib/edit/build.js').then((b) => { b.setBuildMode(true); return true; })`);   // the panels poll the roster while build mode is on
  // what the list says and what the frame shows: a list has no in-place update, so the two can part
  const cwatch = `import('/lib/edit/panels.js').then((E) => ({ said: E.editPanelsDebug().consoleFields().find((f) => f.k === 'cwatch')?.empty ?? null, shown: E.editPanelsDebug().consoleEmpty() }))`;
  const both = (re: string) => `${cwatch}.then((e) => ${re}.test(e.said ?? '') && ${re}.test(e.shown ?? ''))`;
  check('(control) LS4 the answered roster of a world with no scripts says so', await waitFor(both(`/^no scripts in this world/`)), JSON.stringify(await evalJson(cwatch)));
  // the page's debug reads: 'pass' to the world, 'drop' (counted), 'fake': answered here with one script and its log, or
  // 'hold': a log read is kept in __held for the test to answer (the roster is answered as 'fake')
  await evalJson(`import('/lib/net.js').then((m) => { const real = m.net.ws.send.bind(m.net.ws); window.__debugMode = 'drop'; window.__dropped = 0;
    m.net.ws.send = (x) => { const q = JSON.parse(x); if (q.type !== 'debug' || window.__debugMode === 'pass') return real(x);
      if (window.__debugMode === 'drop') { window.__dropped++; return; }
      if (window.__debugMode === 'hold' && !q.scripts) { window.__held.push({ ...q, at: Date.now() }); return; }   // a log read answered later, by the test
      setTimeout(() => m._dispatch(q.scripts ? { type: 'debug', reqId: q.reqId, events: [{ ts: 0, kind: 'script', id: 'chest/blink', attach: 'chest', status: 'active' }] }
        : { type: 'debug', reqId: q.reqId, status: 'active', events: [{ ts: Date.now(), kind: 'script-log', line: 'blink says hi' }] }), 0); };
    return m.net.ws; }).then((s) => (window.__debugWs = s, true))`);
  const unanswered = await pageWaiter(evalJson, 30000)(both(`/couldn't be read/`));
  check("LS4 …and when the world stops answering it, says and shows the scripts couldn't be read, not that there are no scripts", unanswered, JSON.stringify(await evalJson(cwatch)));
  check('(setup) LS4 …the reads were dropped, on the socket the page still uses', await evalJson(`import('/lib/net.js').then((m) => window.__dropped > 0 && m.net.ws === window.__debugWs)`), JSON.stringify(await evalJson(`window.__dropped`)));
  await evalJson(`(window.__debugMode = 'pass', true)`);
  check('LS4 …and says and shows no scripts again once the world answers', await waitFor(both(`/^no scripts in this world/`)), JSON.stringify(await evalJson(cwatch)));
  // LS5 a nonempty roster and a watched log, then no answer: both are kept and marked, neither read as answered
  const consoleNow = `import('/lib/edit/panels.js').then((E) => { const f = E.editPanelsDebug().consoleFields();
    return { rows: (f.find((x) => x.k === 'cwatch')?.rows ?? []).map((r) => r.id), notes: f.filter((x) => x.t === 'info').map((x) => x.value).join(' | '),
      log: f.find((x) => x.k === 'clog')?.label ?? null, lines: f.find((x) => x.k === 'clines')?.lines ?? null, empty: f.find((x) => x.k === 'clines')?.empty ?? null }; })`;
  await evalJson(`(window.__debugMode = 'fake', true)`);
  await evalJson(`import('/lib/edit/panels.js').then((E) => E.editPanelsDebug().watch('chest/blink')).then(() => true)`);
  check('(control) LS5 the answered roster lists the script, and its answered log its line', await waitFor(`${consoleNow}.then((c) => c.rows.includes('chest/blink') && /active/.test(c.log ?? '') && c.lines?.some((l) => /blink says hi/.test(l)))`), JSON.stringify(await evalJson(consoleNow)));
  await evalJson(`(window.__debugMode = 'drop', true)`);
  const kept = await pageWaiter(evalJson, 30000)(`${consoleNow}.then((c) => /couldn't be read/.test(c.notes))`);
  let c5 = await evalJson(consoleNow);
  check("LS5 …with no answer, the script is kept and said to be from the last answer", kept && c5.rows.includes('chest/blink') && /from the last answer/.test(c5.notes), JSON.stringify(c5));
  const logMiss = await pageWaiter(evalJson, 30000)(`${consoleNow}.then((c) => /couldn't be read/.test(c.log ?? ''))`);
  c5 = await evalJson(consoleNow);
  check("LS5 …and the log's line is kept under a header that leads with its couldn't be read", logMiss && c5.lines?.some((l: string) => /blink says hi/.test(l)) && /^the log couldn't be read/.test(c5.log ?? '') && !/active/.test(c5.log ?? ''), JSON.stringify(c5));
  // LS6 two log reads in flight (the Console polls every 2.5 s, a read waits 8 s): the older answer, landing last, changes nothing
  const heldFor = (id: string) => `window.__held.filter((q) => q.script === '${id}')`;
  await evalJson(`(window.__held = [], window.__debugMode = 'hold', true)`);
  check('(setup) LS6 two log reads of the watched script are in flight at once', await pageWaiter(evalJson, 15000)(`${heldFor('chest/blink')}.length >= 2`), JSON.stringify(await evalJson(`window.__held`)));
  const answerLog = (pick: string, status: string, line: string) => evalJson(`import('/lib/net.js').then(async (m) => { const q = ${pick};
    if (q.answered) return Infinity; q.answered = true;   // a read answered once is waiting no more
    await m._dispatch({ type: 'debug', reqId: q.reqId, status: '${status}', events: [{ ts: Date.now(), kind: 'script-log', line: '${line}' }] }); return Date.now() - q.at; })`);   // one evaluate each: the newer lands first; its age says it was still waiting
  await answerLog(`${heldFor('chest/blink')}.at(-1)`, 'active', 'the newer read');
  const olderAge = await answerLog(`${heldFor('chest/blink')}.at(-2)`, 'asleep', 'the older read');   // the read just before: one poll (2.5 s) old
  const c6 = await evalJson(consoleNow);
  check('(setup) LS6 the older read was answered inside its 8 s, so it was still waiting', olderAge < 7500, olderAge);
  check('LS6 …the newer answer stands: its status and line, not the older one\'s', /active/.test(c6.log ?? '') && c6.lines?.some((l: string) => /the newer read/.test(l)) && !c6.lines?.some((l: string) => /the older read/.test(l)), JSON.stringify(c6));
  // LS7 the script watched before: its read, landing after a switch to another script, isn't shown as that one's log
  const before = await evalJson(`${heldFor('chest/blink')}.length`);
  check('(setup) LS7 a fresh log read of chest/blink is in flight', await pageWaiter(evalJson, 15000)(`${heldFor('chest/blink')}.length > ${before}`));
  await evalJson(`import('/lib/edit/panels.js').then((E) => { E.editPanelsDebug().watch('crate/glow'); return true; })`);   // not awaited: its own read is held
  const lateAge = await answerLog(`${heldFor('chest/blink')}.at(-1)`, 'active', 'blink after the switch');
  const c7 = await evalJson(consoleNow);
  check('(setup) LS7 the late read was answered inside its 8 s', lateAge < 7500, lateAge);
  check("LS7 …watching crate/glow, chest/blink's late answer isn't shown under crate/glow's name, and crate/glow's unanswered log says it is waiting",
    /^crate\/glow — …$/.test(c7.log ?? '') && !c7.lines?.length && c7.empty === '(waiting for the log)', JSON.stringify(c7));
  // …nor, answered while nothing was watched, as chest/blink's current log when it is watched again
  const p0 = await evalJson(`${heldFor('chest/blink')}.length`);
  await evalJson(`import('/lib/edit/panels.js').then((E) => { E.editPanelsDebug().watch('chest/blink'); return true; })`);   // not awaited: its read is held
  check('(setup) LS7b chest/blink is watched, its read in flight', await pageWaiter(evalJson, 15000)(`${heldFor('chest/blink')}.length > ${p0}`));
  await evalJson(`import('/lib/edit/panels.js').then((E) => E.editPanelsDebug().watch(null)).then(() => true)`);
  const idleAge = await answerLog(`${heldFor('chest/blink')}.at(-1)`, 'active', 'answered while nothing was watched');
  await evalJson(`import('/lib/edit/panels.js').then((E) => { E.editPanelsDebug().watch('chest/blink'); return true; })`);
  check('(setup) LS7b …watched again, a new read in flight', await pageWaiter(evalJson, 15000)(`${heldFor('chest/blink')}.length > ${p0} + 1`));
  const c7b = await evalJson(consoleNow);
  check("LS7b …and shows no earlier answer as its current log while that read is out", idleAge < 7500 && /^chest\/blink — …$/.test(c7b.log ?? '') && !c7b.lines?.length, JSON.stringify({ idleAge, c7b }));
  await evalJson(`import('/lib/edit/panels.js').then((E) => E.editPanelsDebug().watch(null)).then(() => (window.__debugMode = 'pass', true))`);
  // LS8 (#386 review, auto-review 2): "Unlock it?" can wait (asks queue, edit/confirmcenter.js), so the lock it named may
  // have been lifted and another set by the time it is answered: its Unlock must not lift the new lock unasked
  const card = `(document.querySelector('#confirm-center #cc-title')?.textContent ?? null)`;
  const armedUnlock = `${card} === 'Unlock it?' && document.querySelector('#confirm-center')?.dataset.armed !== undefined`;
  const press = (label: string) => evalJson(`(() => { const b = [...document.querySelectorAll('#confirm-center button')].find((x) => x.textContent === ${JSON.stringify(label)}); b?.click(); return !!b; })()`);
  check('(setup) LS8 the crate holds bob\'s lock', await folded(`!!e['crate']?.c.lock`));
  // the owner's page has read who set it (the inspector names bob): the question is asked, as it is once the panel has painted
  await evalJson(`import('/lib/scenegraph.js').then((S) => { S.sceneSelect('crate'); return true; })`);
  await tryUntil('LS8: the inspector has read the lock', async () => (await evalJson(`/bob/.test(document.querySelector('[data-frame="inspector"]')?.textContent ?? '')`)) || null, { ms: 15000 });
  await evalJson(`import('/lib/edit/panels.js').then((E) => { E.editPanelsDebug().hierDo('lock', 'crate'); return true; })`);
  const asked1 = await waitFor(armedUnlock);
  const lifted = await bobAsks('delete', { id: crate, component: 'lock' }), relocked = await bobAsks('set', { id: crate, component: 'lock', value: true });
  check('(setup) LS8 while it is asked, bob lifts his lock and sets a new one', asked1 && lifted?.ok === true && relocked?.ok === true && await folded(`!!e['crate']?.c.lock`), JSON.stringify({ asked1, lifted, relocked }));
  await evalJson(`(document.querySelector('#confirm-center').dataset.probeOld = '1', true)`);
  const pressed = await press('Unlock');
  // asked again (a new card, about the lock there now), or the lock gone
  const freshCard = `${armedUnlock} && document.querySelector('#confirm-center')?.dataset.probeOld === undefined`;
  await waitFor(`import('/lib/net.js').then((m) => !m.replica.st.entities['crate']?.c.lock || (${freshCard}))`);
  const ls8 = { pressed, again: await evalJson(freshCard), locked: await evalJson(`import('/lib/net.js').then((m) => !!m.replica.st.entities['crate']?.c.lock)`) };
  check('LS8 Unlock on a question whose lock was lifted and set again meanwhile asks again about the new lock, which stays on', ls8.pressed && ls8.again && ls8.locked, JSON.stringify(ls8));
  // the control: Unlock on the question about the lock there now lifts it
  if (ls8.again) await press('Unlock');
  check('LS8b …and Unlock on that question lifts it', ls8.again && await folded(`!e['crate']?.c.lock`), JSON.stringify(ls8));
  check('no page errors', (await evalJson(`window.__errs`))?.length === 0, JSON.stringify(await evalJson(`window.__errs`)));
} catch (e: any) { check('the test ran to the end', false, String(e?.stack ?? e).slice(0, 500)); }
finally {
  (ws as WebSocket | null)?.close();
  console.log(`\n${tally.passed} passed, ${tally.failed} failed`);
  await cleanup(tally.failed ? 1 : 0);
}
process.exit(tally.failed ? 1 : 0);
