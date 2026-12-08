// xr-confirm.lab — the rest of xr-confirm's matrix, run by hand (test/client/xr-confirm-probe.mjs is the gate's part):
// a question asked in a headset is answered in the headset, and the consent edges (a dismissed question is never a
// remembered answer). Three parts at once, each its own browser and owned world; their rows wait on frames of a
// software-rendered session and the arm time's real clock, which is what made them too slow for the gate.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/labs/xr-confirm.lab.mjs
// Then the consent edges (a dismissed question is never a remembered answer): S1 leaving VR mid-question, S2 a moderator's
// warning arriving mid-question, S3 a desk card left open when the session starts and a headset ⏎ elsewhere, S4 two
// consent asks while one is open (mic on → off → on) are one question with one answer, S5 the mic turned off while the
// consent question is open: a Turn on after that keeps the consent but never starts the recognizer.
// Every wait is on the page's own state (wait.ts until): the question on the quad, a promise settled, a quad shown.
// Review #359's rows carry its finding ids: D the desk card's keys, turn and limits; A4/A5 the VR keyboard; Q1/Q2 a
// press and its question; L a lock question that waited; R the real callers (reverting one turns its row red).
// Mutations (must go red): in client/lib/edit/confirmcenter.js confirmCenter, drop the `headset?.active()` branch;
// in audio/voiceconsent.js ensureSttConsent, save a dismissal as false; in xr/xrask.js, settle the open question
// instead of queueing (S2); drop the xr:state(true) closeCenter() (S3a, alone: S3's later rows stay green, a headset
// question closing the card too). The desk card's aimedElsewhere guard is NOT pinned here: dropped, S3 stays green
// (askCenter's headset branch closes the desk card before the VR keyboard's ⏎ arrives). test/client/confirmcenter-test.ts
// pins it ("…and reaches the field it was aimed at" goes red).
// XH/DH (a press counts from when it began): in xr/xrask.js `pressedAt` returns inputAt(e) (XH, XH2); in
// edit/confirmcenter.js arm()'s `clicked` returns armed(e) (DH, DH2). XS: in xrask.js show(), stamp shownAt = performance.now().
// E3/E4: drop `!e.repeat` from Escape in confirmCenter's onKey (E3) and from the quad buttons' Escape (E4).
// DS–DS4 (Space held from before a desk card): in confirmcenter.js arm()'s `spaced`, return on a repeat first.
// XT (the question on the quad's texture before its arm time): in xrask.js show(), showXRPanel('ask', true) before repaint().
import { launchBrowser, checker, noWebGL2, exitVR } from '../harness/probe-harness.mjs';
import { askKit } from '../harness/xr-ask-kit.mjs';
import { until, pause } from '../gate/wait.ts';
const { check, na, done } = checker();
// ?xr=1 forces WebGL, software-rendered on a GPU-less host: every pixel costs, and no row reads one
const { browser, page } = await launchBrowser({ viewport: { width: 320, height: 180 } });
const noGL = await noWebGL2(page);
if (noGL && process.platform === 'win32') {   // windows-latest's gap, as in xr-headset-entry-probe: every row is n/a, with the reason
  na('xr-confirm (every row: an ?xr=1 boot)', `${noGL}: an ?xr=1 boot forces WebGL 2, so nothing here can run`);
  console.log(`OPTIONAL xr-confirm: n/a: ${noGL}`);   // run.ts lists it under "optional, not run"
  await browser.close(); done(` (${noGL})`);
}
// Linux and macOS have the context: losing it there is a FAIL, so the gate can't pass this suite with zero rows
check('H0 precondition: this host gives a page the WebGL 2 context an ?xr=1 boot forces', !noGL, noGL);
if (noGL) { await browser.close(); done(); }

// each part's rows, checked in this order once every part has run
const parts = {
  async headset(k, check) {
    const { pg, dialogs, errs, install, S, ENTER, enterDown, enterUp, ESC, escDown, escUp, SP, spDown, spUp, R, settledR, askTitle, asked, inVR, outVR, stored, fresh, startConsent } = k;
    await inVR();

    // A4 (review #359 2): a text question answered with the laser on its OK, not the keyboard's ⏎: the keyboard goes with it.
    // Left up, it typed into the chat line (its field was gone) and its ⏎ sent that
    await pg.evaluate(async () => globalThis.__px.track('a4', (await import('./lib/edit/confirmcenter.js')).askCenter({ title: 'Name it again', value: '', ok: 'Save' })));
    await asked(/Name it again/, 'A4: the text question is on the ask quad');
    await pg.evaluate(() => globalThis.__px.pull('ask', globalThis.__px.input()));
    await S('A4: the VR keyboard is up for the field', () => globalThis.__px.dq.domQuadOpen('keyboard'));
    await pg.evaluate(() => globalThis.__px.key('o'));
    await S('A4: the field reads "o"', () => globalThis.__px.input()?.value === 'o');
    const a4 = { pressed: await pg.evaluate(() => globalThis.__px.press(/^save$/i)) };
    await settledR('a4', 'A4: the text question answered').catch(() => {});
    Object.assign(a4, await pg.evaluate(() => { const chat = document.getElementById('chatline'); const before = chat?.value ?? null;
      const typed = globalThis.__px.key('x'); return { words: globalThis.__r.a4, kbOpen: globalThis.__px.dq.domQuadOpen('keyboard'), typed, chatBefore: before, chatAfter: chat?.value ?? null }; }));
    check('A4 a text question answered by its OK button takes the VR keyboard with it (nothing typed into chat after)', a4.pressed && a4.words === 'o' && !a4.kbOpen && !a4.typed && a4.chatAfter === a4.chatBefore, JSON.stringify(a4));

    // A5 (review #359 9): the headset field keeps the desk's limit (askCenter's max): the VR keyboard's keys stop at it
    await pg.evaluate(async () => globalThis.__px.track('a5', (await import('./lib/edit/confirmcenter.js')).askCenter({ title: 'Three letters', value: '', max: 3 })));
    await asked(/Three letters/, 'A5: the text question is on the ask quad');
    await pg.evaluate(() => globalThis.__px.pull('ask', globalThis.__px.input()));
    await S('A5: the VR keyboard is up for the field', () => globalThis.__px.dq.domQuadOpen('keyboard'));
    for (const k of ['h', 'i', 'x', 'y']) await pg.evaluate((x) => globalThis.__px.key(x), k);
    const a5typed = await pg.evaluate(() => globalThis.__px.input()?.value ?? null);
    await pg.evaluate(() => globalThis.__px.key('⏎'));
    await settledR('a5', 'A5: the text question answered').catch(() => {});
    check('A5 a headset text question with max 3: four VR keys type three letters, and the answer is those', a5typed === 'hix' && (await R('a5')) === 'hix', JSON.stringify({ typed: a5typed, words: await R('a5') }));

    // Q1 (review #359 17): a headset chooseCenter answers with the choice's own value, as the desk card does (1, not "1")
    await pg.evaluate(async () => globalThis.__px.track('q1', (await import('./lib/edit/confirmcenter.js')).chooseCenter({ title: 'Which kind', choices: [{ v: 1, label: 'one' }, { v: true, label: 'yes' }], cancel: 0 })));
    await asked(/Which kind/, 'Q1: the question is on the ask quad');
    await pg.evaluate(() => globalThis.__px.press(/^one$/));
    await settledR('q1', 'Q1: answered').catch(() => {});
    const q1 = await R('q1');
    check('Q1 a headset choice of value 1 answers 1 (a number), not "1"', q1 === 1, JSON.stringify(q1));

    // Q2 (review #359 16): two questions in line, the same buttons in the same place. Both hands on "Move anyway" in one
    // frame: the first press answers the first question; the second must not answer the next one, which nobody has seen yet
    await pg.evaluate(async () => { const ask = globalThis.__px.ask; const q = () => ask.chooseXR({ title: 'Same place', choices: [{ v: 'through', label: 'Move anyway' }, { v: 'cancel', label: 'Cancel' }], cancel: 'cancel' });
      globalThis.__px.track('q2a', q()); globalThis.__px.track('q2b', q()); return true; });
    await asked(/Same place/, 'Q2: the first question is on the ask quad');
    const q2 = await pg.evaluate(() => { const a = globalThis.__px.press(/move anyway/i), b = globalThis.__px.press(/move anyway/i); return { a, b }; });   // one frame: no await between
    await settledR('q2a', 'Q2: the first question answered').catch(() => {});
    Object.assign(q2, { first: await R('q2a'), second: await R('q2b'), next: await askTitle() });
    await asked(/Same place/, 'Q2: the second question is drawn').catch(() => {});
    await pg.evaluate(() => globalThis.__px.press(/move anyway/i));
    q2.later = await settledR('q2b', 'Q2: the second question answered').then(() => R('q2b'), () => 'unsettled');
    check('Q2 two presses in one frame on two queued questions answer only the one that was drawn', q2.first === 'through' && q2.second === 'unsettled' && /Same place/.test(q2.next ?? ''), JSON.stringify(q2));
    check('…and the next one is answered by a press once it is drawn', q2.later === 'through', JSON.stringify(q2));

    // E2 (cold read): the same in the headset (a keyboard on PCVR): the quad focuses OK, so a held Enter's repeat would close
    // the next question in line, a door or a log out, as nobody chose
    await pg.evaluate(() => { const q = (t) => globalThis.__px.ask.chooseXR({ title: t, choices: [{ v: 'ok', label: 'OK' }, { v: 'cancel', label: 'Cancel' }], cancel: 'cancel', focus: 'ok' });
      globalThis.__px.track('e2a', q('Held in VR A')); globalThis.__px.track('e2b', q('Held in VR B')); return true; });
    await asked(/Held in VR A/, 'E2: the first question can be answered');
    await enterDown();
    await settledR('e2a', 'E2: the first question answered').catch(() => {});
    const e2 = { a: await R('e2a') };
    await asked(/Held in VR B/, 'E2: the second question can be answered').catch(() => {});
    e2.focused = await pg.evaluate(() => document.activeElement?.textContent ?? null);
    await enterDown(true); await enterDown(true); await enterUp();
    e2.b = await R('e2b');
    if (e2.b === 'unsettled') { await pg.evaluate(() => globalThis.__px.press(/^cancel$/i)); await settledR('e2b', 'E2: the second question answered').catch(() => {}); }
    console.log('  · E2', JSON.stringify(e2));
    check('E2 Enter held down in a headset answers the question it was pressed on, and its auto-repeat never answers the next one (focused on OK)', e2.a === 'ok' && e2.focused === 'OK' && e2.b === 'unsettled', JSON.stringify(e2));
    // E4: Escape held in a headset, likewise: one question's cancel, never the next one's
    await pg.evaluate(() => { const q = (t) => globalThis.__px.ask.chooseXR({ title: t, choices: [{ v: 'ok', label: 'OK' }, { v: 'cancel', label: 'Cancel' }], cancel: 'cancel', focus: 'ok' });
      globalThis.__px.track('e4a', q('Esc in VR A')); globalThis.__px.track('e4b', q('Esc in VR B')); return true; });
    await asked(/Esc in VR A/, 'E4: the first question can be answered');
    await escDown();
    await settledR('e4a', 'E4: the first question dismissed').catch(() => {});
    const e4 = { a: await R('e4a') };
    await asked(/Esc in VR B/, 'E4: the second question can be answered').catch(() => {});
    e4.focused = await pg.evaluate(() => document.activeElement?.textContent ?? null);
    await escDown(true); await escDown(true); await escUp();
    e4.b = await R('e4b');
    if (e4.b === 'unsettled') { await pg.evaluate(() => globalThis.__px.press(/^cancel$/i)); await settledR('e4b', 'E4: the second question answered').catch(() => {}); }
    console.log('  · E4', JSON.stringify(e4));
    check('E4 Escape held down in a headset dismisses the question it was pressed on, and its auto-repeat never the next one', e4.a === 'cancel' && e4.focused === 'OK' && e4.b === 'unsettled', JSON.stringify(e4));

    // ---- the consent edges: a dismissed question is never a remembered answer ----

    // S1: leave the headset while the consent question is open
    await fresh(); await inVR();
    await startConsent(); await asked(/speech-to-text/, 'S1: the consent question is open');
    const s1asked = await askTitle();
    await exitVR(pg); await settledR('cr', 'S1: leaving VR answers the open question').catch(() => {});
    const s1 = { asked: s1asked, resolved: await R('cr'), stored: await stored() };
    check('S1 leaving VR mid-consent: the question was open, ensureSttConsent says no for now, and nothing is remembered (sttConsent still null)',
      /speech-to-text/i.test(s1.asked ?? '') && s1.resolved === false && s1.stored === null, JSON.stringify(s1));

    // S2: a moderator's warning arrives while the consent question is open (same page: still never asked)
    await inVR();
    await startConsent(); await asked(/speech-to-text/, 'S2: the consent question is open');
    await pg.evaluate(async () => { (await import('./lib/base.js')).bus.emit('warned', { by: 'Mod Rowan', reason: 'probe' }); return true; });
    // the warning is asked (people.js imports xrask.js first): it either waits in line or replaced the question
    await S('S2: the warning was asked', () => (globalThis.__px.ask.xrAskState()?.waiting ?? 0) > 0 || /moderator/i.test(globalThis.__px.ask.xrAskState()?.title ?? '')).catch(() => {});
    const s2 = { open: await askTitle(), stored: await stored(), resolved: await R('cr') };
    // (review #359 8) answered with a keyboard's Enter: the headset question focuses its safe choice (Keep it off), as the desk card does
    s2.focused = await pg.evaluate(() => document.activeElement?.textContent ?? null);
    await pg.keyboard.press('Enter'); s2.pressed = true;
    await settledR('cr', 'S2: the consent question answered').catch(() => {});
    s2.after = { stored: await stored(), resolved: await R('cr'), next: await askTitle() };
    check("S2 a warning mid-consent waits behind it: the consent question stays open and unanswered (sttConsent null)",
      /speech-to-text/i.test(s2.open ?? '') && s2.stored === null && s2.resolved === 'unsettled', JSON.stringify(s2));
    check("…then Enter on its focused Keep it off answers it, remembered (false), and the warning is asked next", s2.pressed && s2.after.stored === false && s2.after.resolved === false && /moderator/i.test(s2.after.next ?? ''), JSON.stringify(s2.after));
    await pg.evaluate(() => globalThis.__px.press(/understand|ok/i));

    // S3: the desk consent card is open when the session starts; then a headset text question answered with the VR keyboard's ⏎
    await outVR(); await fresh(); await startConsent();
    const s3card = await S('S3: the desk consent card is open', () => !!document.querySelector('#confirm-center')).catch(() => false);
    await inVR();
    // (review #359 3) read before anything else is asked: a headset question closes the desk card too, so a row read after
    // one can't tell whether entering VR did
    const s3enter = await pg.evaluate(() => ({ card: !!document.querySelector('#confirm-center'), consent: globalThis.__r.cr }));
    check('S3a entering VR dismisses the open desk card by itself (a dismissal: no for now, nothing stored)', s3card && !s3enter.card && s3enter.consent === false && (await stored()) === null, JSON.stringify(s3enter));
    await pg.evaluate(async () => globalThis.__px.track('w', (await import('./lib/edit/confirmcenter.js')).askCenter({ title: 'Name it', value: '' })));
    await asked(/Name it/, 'S3: the text question is on the ask quad');
    await S('S3: the VR keyboard is up for the field', () => globalThis.__px.dq.domQuadOpen('keyboard'));
    const s3keys = [];
    for (const [k, want] of [['h', 'h'], ['i', 'hi']]) { s3keys.push(await pg.evaluate((x) => globalThis.__px.key(x), k)); await S(`S3: the field reads "${want}"`, (w) => globalThis.__px.input()?.value === w, want).catch(() => {}); }
    s3keys.push(await pg.evaluate(() => globalThis.__px.key('⏎')));
    await settledR('w', 'S3: the text question answered').catch(() => {});
    const s3 = { cardAtStart: s3card, keys: s3keys, words: await R('w'), stored: await stored(), card: await pg.evaluate(() => !!document.querySelector('#confirm-center')) };
    check('S3 a desk consent card open at session start never takes the headset ⏎: sttConsent stays null', s3.cardAtStart && s3.stored === null, JSON.stringify(s3));
    check('…and the headset text question gets "hi"', s3.words === 'hi', JSON.stringify(s3));

    // S4: mic on → off → on while the consent question is open: two ensureSttConsent calls. One question, one answer:
    // a second copy queued behind it would ask again after Turn on, and its Keep it off would overwrite the yes just given
    const s4pre = { stored: await stored(), open: await askTitle() };
    await pg.evaluate(async () => { const vc = await import('./lib/audio/voiceconsent.js'); globalThis.__px.track('s4a', vc.ensureSttConsent()); globalThis.__px.track('s4b', vc.ensureSttConsent()); return true; });
    await asked(/speech-to-text/, 'S4: the consent question is open');
    const s4 = { q1: await askTitle(), pressed: await pg.evaluate(() => globalThis.__px.press(/turn on/i)) };
    await settledR('s4a', 'S4: the first ask answered');
    // a second copy, had it been queued, is asked the moment the first is settled (xrask.js settle → show)
    s4.afterYes = await pg.evaluate(() => ({ a: globalThis.__r.s4a, b: globalThis.__r.s4b, next: globalThis.__px.ask.xrAskState()?.title ?? null }));
    s4.afterYes.stored = await stored();
    if (s4.afterYes.next) { await pg.evaluate(() => globalThis.__px.press(/keep it off/i)); await settledR('s4b', 'S4: the copy answered').catch(() => {}); }   // the copy, answered: the stale answer would win
    s4.end = { a: await R('s4a'), b: await R('s4b'), stored: await stored(), next: await askTitle() };
    check('S4 two consent asks while one is open show one question: after Turn on nothing more is asked',
      s4pre.stored === null && !s4pre.open && /speech-to-text/i.test(s4.q1 ?? '') && s4.pressed && s4.afterYes.next === null, JSON.stringify({ s4pre, ...s4 }));
    check('…both callers get the one answer (true), and the stored value is that press', s4.end.a === true && s4.end.b === true && s4.end.stored === true, JSON.stringify(s4.end));

  },
  async locks(k, check) {
    const { pg, dialogs, errs, install, S, ENTER, enterDown, enterUp, ESC, escDown, escUp, SP, spDown, spUp, R, settledR, askTitle, asked, inVR, outVR, stored, fresh, startConsent } = k;
    await inVR();

    // ---- the lock question in line behind another (review #359 14, 15): it may be answered long after it was asked ----
    const req = (verb, args) => pg.evaluate(async ([v, a]) => { const r = await (await import('./lib/net.js')).sendRequest(v, a); return { ok: r.ok, refused: r.refused?.code ?? null, ids: r.ids ?? null }; }, [verb, args]);
    // the authority mints a thing's id: '$lkp' is the request's placeholder, and the page keeps the id it became (__lk)
    const made = await req('create', { id: '$lkp', components: { transform: { pos: [3, 0, 3], q: [0, 0, 0, 1], scale: [1, 1, 1] }, label: 'lock probe' } });
    const LK = made.ids?.$lkp ?? null;
    await pg.evaluate((id) => { globalThis.__lk = id; return true; }, LK);
    const lockedNow = () => pg.evaluate(async () => !!(await import('./lib/edit/writes.js')).compsOf(globalThis.__lk)?.lock);
    const lk0 = await req('set', { id: LK, component: 'lock', value: true });
    await S('L: the lock is in the fold', async () => !!(await import('./lib/edit/writes.js')).compsOf(globalThis.__lk)?.lock).catch(() => {});
    const blocker = (name) => pg.evaluate((n) => globalThis.__px.track(n, globalThis.__px.ask.chooseXR({ title: 'Blocking question', choices: [{ v: 'ok', label: 'OK' }], cancel: 'ok' })), name);
    const onQuad = async () => { const f = async () => pg.evaluate(async () => ({ f: (await import('./lib/render/perf.js')).perf.frameNo, xr: (await import('./lib/xr/xrask.js')).xrActive(), hidden: document.hidden, t: performance.now() })); const a = await f(); const b = await until('frames move', async () => { const x = await f(); return x.f > a.f + 2 ? x : null; }, { ms: 90000 }).catch(() => f()); return JSON.stringify({ a, b, q: await pg.evaluate(() => globalThis.__px.ask.xrAskState()) }); };
    // a move of the locked thing, through edit/writes.js send (its revert counted: what a cancelled gesture runs)
    const move = (name, x) => pg.evaluate(async ([n, px]) => { globalThis.__reverts = 0; const E = await import('./lib/edit/writes.js');
      return globalThis.__px.track(n, E.sendOps([{ verb: 'set', args: { id: globalThis.__lk, component: 'transform', value: { pos: [px, 0, 3], q: [0, 0, 0, 1], scale: [1, 1, 1] } } }], { what: 'move the lock probe', expect: false, revert: () => { globalThis.__reverts++; E.revertPose(globalThis.__lk); } }).then((r) => r.ok)); }, [name, x]);
    const inLine = () => S('L: the lock question waits behind the open one', () => (globalThis.__px.ask.xrAskState()?.waiting ?? 0) > 0);

    // L1 (14): cancelled after a newer drag of the same thing began: the old revert must not yank it back under the hand
    await blocker('b1'); await asked(/Blocking/, 'L1: the blocking question is open').catch(async (e) => { throw new Error(`${e.message}; on the quad: ${await onQuad()}`); });
    await move('m1', 4); await inLine().catch(() => {});
    await pg.evaluate(async () => { (await import('./lib/net.js')).sendDrag(globalThis.__lk, [5, 0, 3], 0); return true; });   // a newer drag of it (build.js, gizmo.js, inspect.js all send these)
    await pg.evaluate(() => globalThis.__px.press(/^ok$/i));
    await asked(/locked/, 'L1: the lock question is asked').catch(() => {});
    await pg.evaluate(() => globalThis.__px.press(/cancel/i));
    await settledR('m1', 'L1: the move settled').catch(() => {});
    const l1 = { made, lk0, moved: await R('m1'), reverts: await pg.evaluate(() => globalThis.__reverts) };
    check('L1 a queued lock question cancelled after a newer drag of the thing began leaves the thing to that drag (no revert)', l1.made.ok && l1.lk0.ok && l1.moved === false && l1.reverts === 0, JSON.stringify(l1));

    // L1g: the same, for a GROUP move (a multi-select drag: #352): a newer drag took only one of its things. That one stays
    // under the hand; the others still go back where the log has them, as any cancelled move puts its things back
    const mate = await req('create', { id: '$lkq', components: { transform: { pos: [2, 0, 3], q: [0, 0, 0, 1], scale: [1, 1, 1] }, label: 'lock probe mate' } });
    await pg.evaluate((id) => { globalThis.__lk2 = id; return true; }, mate.ids?.$lkq ?? null);
    await blocker('b1g'); await asked(/Blocking/, 'L1g: the blocking question is open').catch(async (e) => { throw new Error(`${e.message}; on the quad: ${await onQuad()}`); });
    await pg.evaluate(async () => { const E = await import('./lib/edit/writes.js'); const { bus } = await import('./lib/base.js');
      globalThis.__putBack = []; if (!globalThis.__putBackOn) { globalThis.__putBackOn = true; bus.on('pose-revert', (e) => globalThis.__putBack?.push(e.id)); }
      const ids = [globalThis.__lk, globalThis.__lk2], op = (id, x) => ({ verb: 'set', args: { id, component: 'transform', value: { pos: [x, 0, 3], q: [0, 0, 0, 1], scale: [1, 1, 1] } } });
      return globalThis.__px.track('m1g', E.sendOps([op(ids[0], 4), op(ids[1], 1)], { what: 'move 2 things', expect: false, revert: () => ids.forEach((i) => E.revertPose(i)) }).then((r) => r.ok)); });
    await inLine().catch(() => {});
    await pg.evaluate(async () => { (await import('./lib/net.js')).sendDrag(globalThis.__lk, [5, 0, 3], 0); return true; });   // a newer drag of the locked one alone
    await pg.evaluate(() => globalThis.__px.press(/^ok$/i));
    await asked(/locked/, 'L1g: the lock question is asked').catch(() => {});
    await pg.evaluate(() => globalThis.__px.press(/cancel/i));
    await settledR('m1g', 'L1g: the group move settled').catch(() => {});
    const l1g = { mate: mate.ok, moved: await R('m1g'), putBack: await pg.evaluate(() => globalThis.__putBack.map((i) => (i === globalThis.__lk ? 'held' : i === globalThis.__lk2 ? 'mate' : i))) };
    check('L1g a queued lock question on a group move, cancelled after a newer drag took one of its things: the others go back, that one stays',
      l1g.mate && l1g.moved === false && l1g.putBack.includes('mate') && !l1g.putBack.includes('held'), JSON.stringify(l1g));

    // L1h: a multi-select edit's revert puts back the whole selection (edit/panels.js, inspect.js commitMany:
    // ids.forEach(revertPose)), and a delta edit may write only some of it. Selected {lk, mate, third}, the write sets lk
    // and third; a newer drag takes lk and mate. mate is in no write of the request, yet that drag holds it: it stays too
    const third = await req('create', { id: '$lkr', components: { transform: { pos: [1, 0, 3], q: [0, 0, 0, 1], scale: [1, 1, 1] }, label: 'lock probe third' } });
    await pg.evaluate((id) => { globalThis.__lk3 = id; return true; }, third.ids?.$lkr ?? null);
    await blocker('b1h'); await asked(/Blocking/, 'L1h: the blocking question is open').catch(async (e) => { throw new Error(`${e.message}; on the quad: ${await onQuad()}`); });
    await pg.evaluate(async () => { const E = await import('./lib/edit/writes.js');
      globalThis.__putBack = [];
      const sel = [globalThis.__lk, globalThis.__lk2, globalThis.__lk3], op = (id, x) => ({ verb: 'set', args: { id, component: 'transform', value: { pos: [x, 0, 3], q: [0, 0, 0, 1], scale: [1, 1, 1] } } });
      return globalThis.__px.track('m1h', E.sendOps([op(sel[0], 4), op(sel[2], 0)], { what: 'pos.x on 3 things', expect: false, revert: () => sel.forEach((i) => E.revertPose(i)) }).then((r) => r.ok)); });
    await inLine().catch(() => {});
    await pg.evaluate(async () => { const N = await import('./lib/net.js'); N.sendDrag(globalThis.__lk, [5, 0, 3], 0); N.sendDrag(globalThis.__lk2, [6, 0, 3], 0); return true; });   // a newer group drag of lk + mate
    await pg.evaluate(() => globalThis.__px.press(/^ok$/i));
    await asked(/locked/, 'L1h: the lock question is asked').catch(() => {});
    await pg.evaluate(() => globalThis.__px.press(/cancel/i));
    await settledR('m1h', 'L1h: the multi edit settled').catch(() => {});
    const l1h = { third: third.ok, moved: await R('m1h'), putBack: await pg.evaluate(() => globalThis.__putBack.map((i) => (i === globalThis.__lk ? 'held' : i === globalThis.__lk2 ? 'mate' : i === globalThis.__lk3 ? 'third' : i))) };
    check('L1h a cancelled multi-select edit that wrote only some of its selection: a thing a newer drag took stays under the hand even outside the write; the untaken one goes back',
      l1h.third && l1h.moved === false && l1h.putBack.includes('third') && !l1h.putBack.includes('held') && !l1h.putBack.includes('mate'), JSON.stringify(l1h));

    // L2 (15): while the question waits, the lock it names is lifted and a new one set: 🔓 Unlock must not lift the new one
    await blocker('b2'); await asked(/Blocking/, 'L2: the blocking question is open').catch(async (e) => { throw new Error(`${e.message}; on the quad: ${await onQuad()}`); });
    await move('m2', 4); await inLine().catch(() => {});
    const relock = { off: await req('delete', { id: LK, component: 'lock' }), on: await req('set', { id: LK, component: 'lock', value: true }) };
    await S('L2: the new lock is in the fold', async () => !!(await import('./lib/edit/writes.js')).compsOf(globalThis.__lk)?.lock).catch(() => {});
    await pg.evaluate(() => globalThis.__px.press(/^ok$/i));
    await asked(/locked/, 'L2: the lock question is asked').catch(() => {});
    await pg.evaluate(async () => { const { bus } = await import('./lib/base.js'); globalThis.__unlocks = 0; bus.on('edit-done', (e) => { if (/^unlock /.test(e?.what ?? '')) globalThis.__unlocks++; }); return true; });
    const id0 = await pg.evaluate(() => globalThis.__px.ask.xrAskState()?.id ?? null);
    const hit = await pg.evaluate(() => globalThis.__px.press(/unlock/i));
    // the right answer is the question again, about the lock there now; the wrong one deletes it and moves the thing
    const again = await S('L2: asked again, or the move settled', () => /locked/i.test(globalThis.__px.ask.xrAskState()?.title ?? '') || globalThis.__r.m2 !== 'unsettled').catch(() => false);
    const l2 = { relock, hit, again, askedAgain: /locked/i.test((await askTitle()) ?? '') && (await pg.evaluate(() => globalThis.__px.ask.xrAskState()?.id ?? null)) !== id0,   // a new question, not the old one left open
      unlocks: await pg.evaluate(() => globalThis.__unlocks), moved: await R('m2'), locked: await lockedNow() };
    if (l2.askedAgain) { await asked(/locked/, 'L2: the second lock question is drawn'); await pg.evaluate(() => globalThis.__px.press(/cancel/i)); await settledR('m2', 'L2: the move settled').catch(() => {}); }
    check('L2 🔓 Unlock on a queued question whose lock was replaced asks again, and the new lock stays on', relock.off.ok && relock.on.ok && l2.hit && l2.askedAgain && l2.unlocks === 0 && l2.locked === true, JSON.stringify(l2));

    const nDialogs = dialogs.length;
    // save as blueprint (edit/panels.js bpsave → askCenter): the Build tab's own button, with the lock probe selected
    await pg.evaluate(async () => { (await import('./lib/edit/build.js')).setBuildMode(true); return true; });
    await pg.evaluate(() => { document.querySelector('.edit-tab[data-tab="build"]')?.click(); return true; });
    await pg.evaluate(async () => { (await import('./lib/scenegraph.js')).sceneSelect(globalThis.__lk); return true; });
    await pg.evaluate(() => { globalThis.__bp = () => [...(document.querySelector('[data-frame="build"]')?.querySelectorAll('.sp-btn') ?? [])].find((b) => /save as blueprint/.test(b.textContent) && !b.disabled); return true; });
    await S('R4: Build offers "save as blueprint"', () => !!globalThis.__bp()).catch(() => {});
    await pg.evaluate(() => { globalThis.__bp()?.click(); return true; });
    const r4 = await asked(/blueprint/, 'R4: the blueprint name is asked on the ask quad').then(() => true, () => false);
    const r4input = await pg.evaluate(() => globalThis.__px.input()?.value ?? null);
    if (r4) { await pg.evaluate(() => globalThis.__px.press(/^cancel$/i)); await S('R4: answered', () => !globalThis.__px.ask.xrAskState()); }
    await pg.evaluate(async () => { (await import('./lib/edit/build.js')).setBuildMode(false); return true; });
    check('R4 in a headset, Save as blueprint asks for its name on the ask quad, its label offered', r4 && r4input === 'lock probe', JSON.stringify({ r4input, dialogs: dialogs.slice(nDialogs) }));
  },
  async arm(k, check) {
    const { pg, dialogs, errs, install, S, ENTER, enterDown, enterUp, ESC, escDown, escUp, SP, spDown, spUp, R, settledR, askTitle, asked, inVR, outVR, stored, fresh, startConsent } = k;
    // S5: mic on → consent question opens → mic off → Turn on. The yes is a real press and is kept, but the mic is off now:
    // the recognizer (SpeechRecognition holds its own capture, audio to the vendor) must not start. A fake transport and a
    // fake recognizer stand in for the SFU bridge and the browser's engine, so the row counts start() calls exactly
    await fresh(); await inVR();
    await pg.evaluate(async () => {
      const f = globalThis.__s5 = { live: false, starts: 0 };
      window.__voiceRelayAbsent = false;
      window.__sfuMic = async () => { f.live = !f.live; return f.live; };
      window.__sfuMicOn = () => f.live;
      window.SpeechRecognition = class { start() { f.starts++; } stop() {} abort() {} };
      globalThis.__px.track('flip', (await import('./lib/audio/mictoggle.js')).flipMic().then(() => true));   // it resolves to undefined, which settledR reads as not yet
      return true;
    });
    await asked(/speech-to-text/, 'S5: the consent question is open');
    const s5 = { q: await askTitle(), liveAtAsk: await pg.evaluate(() => globalThis.__s5.live) };
    await pg.evaluate(async () => { await (await import('./lib/audio/mictoggle.js')).flipMic(); return true; });   // mic off while the question is open
    s5.liveAtPress = await pg.evaluate(() => globalThis.__s5.live);
    s5.pressed = await pg.evaluate(() => globalThis.__px.press(/turn on/i));
    await settledR('flip', 'S5: the first mic-on finished').catch(() => {});
    Object.assign(s5, await pg.evaluate(() => ({ flipped: globalThis.__r.flip === 'unsettled' ? 'unsettled' : 'done', starts: globalThis.__s5.starts, live: globalThis.__s5.live, next: globalThis.__px.ask.xrAskState()?.title ?? null })));
    s5.stored = await stored();
    await pg.evaluate(async () => { (await import('./lib/audio/stt.js')).setSTT(false); return true; });   // tidy: nothing of this row outlives it
    check('S5 mic turned off while the consent question is open, then Turn on: the recognizer never starts',
      /speech-to-text/i.test(s5.q ?? '') && s5.liveAtAsk && !s5.liveAtPress && s5.pressed && s5.flipped === 'done' && s5.starts === 0, JSON.stringify(s5));
    check('…and the consent is still stored (true): that was a real press', s5.stored === true && s5.next === null, JSON.stringify(s5));


    // X (cold read of #359's fixes): a press meant for the question that just closed never answers the one that took its
    // place. The ask quad's buttons always sit in its bottom row, so the consent question's Turn on appears under a
    // notice's OK. One frame (#16) is ~11 ms; a double-press, or a press aimed at a card closing by itself, comes
    // 100–300 ms later. A question can't be answered until it has been shown for ARM_MS (confirmcenter.js), as browsers do
    // for permission prompts; a press before then is dropped, not kept for later
    await fresh(); await inVR();
    await pg.evaluate(() => globalThis.__px.track('xn', globalThis.__px.ask.chooseXR({ title: 'refused — nothing changed', body: 'probe', choices: [{ v: 'ok', label: 'OK' }], cancel: 'ok' })));
    await asked(/refused/, 'X: the notice is drawn');
    await startConsent();   // the real ensureSttConsent question, in line behind the notice
    await S('X: the consent question waits behind the notice', () => (globalThis.__px.ask.xrAskState()?.waiting ?? 0) > 0);
    // in the page, in one task: OK pressed at its left quarter (where Turn on will be), then the same spot again a person's
    // double-press later (120 ms); both through the laser. A headset draws ~11 frames in that time, so the consent question
    // has been drawn and #16's gate is passed. This host's software loop blocks the main thread 1–2 s a frame, so any wait
    // that yields to it is a second long: the row spins the 120 ms instead (the passing of time is what is under test) and
    // counts the one frame a headset would have drawn meanwhile (perf.frameNo + 1, the value the loop writes on its next tick)
    const x = await pg.evaluate(async () => {
      const { btn, pull, dq } = globalThis.__px; const { perf } = await import('./lib/render/perf.js');
      const r = btn('ask', /^ok$/i).getBoundingClientRect(), pt = { x: r.left + r.width * 0.25, y: r.top + r.height / 2 };
      // the frame is laid out offscreen while presenting (domquad.js), so elementFromPoint can't see it: the button whose box holds the point
      const under = () => [...dq.domQuadTexture('ask').dom.querySelectorAll('button')].find((b) => { const q = b.getBoundingClientRect(); return q.height > 0 && pt.x >= q.left && pt.x <= q.right && pt.y >= q.top && pt.y <= q.bottom; }) ?? null;
      const pressAt = () => { const b = under(); return b ? pull('ask', b) != null : false; };
      const t0 = performance.now(), x1 = pressAt(), f0 = perf.frameNo ?? 0;
      perf.frameNo = f0 + 1; globalThis.__px.ask.xrAskTick?.();   // the frame that drew it, and the next one starting
      while (performance.now() - t0 < 120) { /* a double-press's gap, with no frame able to run in it */ }
      const label = under()?.textContent ?? null, ms = Math.round(performance.now() - t0), x2 = pressAt();
      return { x1, label, ms, x2 };
    });
    Object.assign(x, { notice: await R('xn'), consent: await R('cr'), stored: await stored(), arm: await pg.evaluate(async () => (await import('./lib/edit/confirmcenter.js')).ARM_MS ?? null) });
    console.log('  · X', JSON.stringify(x));
    check('X a press at the notice\'s spot 120 ms and a frame after it went never answers the consent question under it (sttConsent null)',
      x.x1 && x.notice === 'ok' && x.label === 'Turn on' && x.x2 && x.consent === 'unsettled' && x.stored === null && !(x.ms >= (x.arm ?? Infinity)), JSON.stringify(x));
    // the press was dropped, not kept: once the question can be answered it is still open, and a press then is the answer
    await asked(/speech-to-text/, 'X: the consent question can be answered').catch(() => {});
    const xl = { still: await R('cr') };
    xl.pressed = await pg.evaluate(() => globalThis.__px.press(/turn on/i));
    xl.consent = await settledR('cr', 'X: the consent question answered').then(() => R('cr'), () => 'unsettled'); xl.stored = await stored();
    check('…the dropped press is not kept for later, and a press once the question can be answered is its answer (true)', xl.still === 'unsettled' && xl.pressed && xl.consent === true && xl.stored === true, JSON.stringify(xl));

    // XH (cold review of the arm time): the arm time counts from when a press STARTED. X's presses click at once; the
    // trigger clicks at its release (xr.js: domQuadsPress on trigger down, domQuadsRelease on trigger up), so a double-press
    // whose second press starts inside ARM_MS and is let go after it was answering the question nobody had seen yet.
    // Same spot as X (OK's left quarter, where Turn on appears), same spun time and one counted frame
    const xrHeld = async (tag, down, up) => {
      await fresh(); await inVR();
      await pg.evaluate(() => globalThis.__px.track('xn', globalThis.__px.ask.chooseXR({ title: 'refused — nothing changed', body: 'probe', choices: [{ v: 'ok', label: 'OK' }], cancel: 'ok' })));
      await asked(/refused/, `${tag}: the notice is drawn`);
      await startConsent();
      await S(`${tag}: the consent question waits behind the notice`, () => (globalThis.__px.ask.xrAskState()?.waiting ?? 0) > 0);
      const h = await pg.evaluate(async ({ down, up }) => {
        const { btn, ray, dq } = globalThis.__px; const { perf } = await import('./lib/render/perf.js');
        const r = btn('ask', /^ok$/i).getBoundingClientRect(), pt = { x: r.left + r.width * 0.25, y: r.top + r.height / 2 };
        const p1 = dq.domQuadsPress(ray('ask', pt)); dq.domQuadsRelease(p1?.press);   // the first trigger click: answers the notice
        const t0 = performance.now(), f0 = perf.frameNo ?? 0;
        perf.frameNo = f0 + 1; globalThis.__px.ask.xrAskTick?.();   // as X
        const spin = (ms) => { while (performance.now() - t0 < ms) { /* time passing, no frame able to run */ } };
        spin(down); const p2 = dq.domQuadsPress(ray('ask', pt)); const downMs = Math.round(performance.now() - t0);
        spin(up); const upMs = Math.round(performance.now() - t0); dq.domQuadsRelease(p2?.press);
        return { first: !!p1?.press, under: p2?.press?.el?.textContent ?? null, downMs, upMs };
      }, { down, up });
      Object.assign(h, { notice: await R('xn'), consent: await R('cr'), stored: await stored() });
      console.log(`  · ${tag}`, JSON.stringify(h));
      return h;
    };
    for (const [tag, down, up] of [['XH', 300, 470], ['XH2', 120, 470]]) {
      const h = await xrHeld(tag, down, up);
      check(`${tag} a trigger press begun ${down} ms after the notice went and let go at ${up} never answers the consent question under it (sttConsent null)`,
        h.first && h.notice === 'ok' && h.under === 'Turn on' && h.downMs < 450 && h.upMs >= 450 && h.consent === 'unsettled' && h.stored === null, JSON.stringify(h));
    }

    // XS (cold review of the arm time): a question's ARM_MS starts once it has been drawn, on the frame after (xrask.js
    // xrAskTick), not when it was asked. A frame that takes 600 ms as the question appears (a shader compiling for it) left
    // it in sight ~100 ms when a press 700 ms after the ask counted. In one task, as X: the stall spun, the frame that drew
    // it counted, the next tick stood in for (xrAskTick is the frame loop's first system), then 100 ms, then a press
    await fresh(); await inVR();
    const xs = await pg.evaluate(async () => {
      const { btn, pull, ask, track } = globalThis.__px; const { perf } = await import('./lib/render/perf.js');
      const vc = await import('./lib/audio/voiceconsent.js');
      const t0 = performance.now(), f0 = perf.frameNo ?? 0;
      track('cr', vc.ensureSttConsent());   // asked now: the question is on the quad at once
      const spin = (ms) => { while (performance.now() - t0 < ms) { /* */ } };
      spin(600); perf.frameNo = f0 + 1; ask.xrAskTick?.();
      const stallMs = Math.round(performance.now() - t0);
      spin(stallMs + 100); const title = ask.xrAskState()?.title ?? null, b = btn('ask', /turn on/i), ms = Math.round(performance.now() - t0), hit = b ? pull('ask', b) != null : false;
      return { title, stallMs, ms, hit };
    });
    Object.assign(xs, { consent: await R('cr'), stored: await stored() });
    console.log('  · XS', JSON.stringify(xs));
    check('XS a press 100 ms after a 600 ms frame that drew the consent question never answers it (sttConsent null)',
      /speech-to-text/i.test(xs.title ?? '') && xs.hit && xs.stallMs >= 600 && xs.ms >= 450 && xs.consent === 'unsettled' && xs.stored === null, JSON.stringify(xs));
    await asked(/speech-to-text/, 'XS: the consent question can be answered').catch(() => {});
    const xs2 = { pressed: await pg.evaluate(() => globalThis.__px.press(/turn on/i)) };
    xs2.consent = await settledR('cr', 'XS: the consent question answered').then(() => R('cr'), () => 'unsettled');
    check('…and once it has been up ARM_MS, a press is its answer (true)', xs2.pressed && xs2.consent === true, JSON.stringify(xs2));

    // XT (cold review of the press time): "drawn" means the question is on the quad's texture. HTMLMesh rasterises the
    // frame's DOM when the quad is shown, and again for a DOM change only on a ≥16 ms timer: had the quad been shown before
    // the question was painted into its frame, the frame after showed an empty card, and a long task before the timer ran
    // (a shader compiling) ate the arm time of a question nobody could read. In one task, as XS: the question asked, the
    // next frame's tick, a 600 ms long task, a press at 700 ms. The row watches the quad's own texture: the question must
    // be on it before the arm time starts. Mutation: in xrask.js show(), showXRPanel('ask', true) before repaint()
    await fresh(); await inVR();
    await pg.evaluate(() => globalThis.__px.track('xtn', globalThis.__px.ask.chooseXR({ title: 'probe notice', choices: [{ v: 'ok', label: 'OK' }], cancel: 'ok' })));
    await asked(/probe notice/, 'XT: a notice first, so the ask quad is built and its texture can be watched');
    await pg.evaluate(() => globalThis.__px.press(/^ok$/i)); await settledR('xtn', 'XT: the notice answered');
    const xt = await pg.evaluate(async () => {
      const { btn, pull, ask, dq, track } = globalThis.__px; const { perf } = await import('./lib/render/perf.js');
      const vc = await import('./lib/audio/voiceconsent.js');
      const map = dq.domQuadTexture('ask'), rasters = [], orig = map.update;
      map.update = function () { rasters.push([performance.now(), /speech-to-text/i.test(this.dom.textContent)]); return orig.call(this); };
      const t0 = performance.now(), f0 = perf.frameNo ?? 0;
      track('cr', vc.ensureSttConsent());
      perf.frameNo = f0 + 1; ask.xrAskTick();   // the next frame begins: the arm time starts here
      const tickMs = performance.now() - t0;
      const spin = (ms) => { while (performance.now() - t0 < ms) { /* a long task, before HTMLMesh's raster timer can run */ } };
      spin(600); const b = btn('ask', /turn on/i); spin(700);
      const hit = b ? pull('ask', b) != null : false, same = dq.domQuadTexture('ask') === map;
      delete map.update;   // the prototype's again
      const first = rasters.find(([, has]) => has);
      return { same, hit, rasters: rasters.length, firstWithQuestionMs: first ? Math.round(first[0] - t0) : null, tickMs: Math.round(tickMs), title: ask.xrAskState()?.title ?? null };
    });
    Object.assign(xt, { consent: await R('cr'), stored: await stored() });
    console.log('  · XT', JSON.stringify(xt));
    check('XT the consent question is on the ask quad\'s texture before its arm time starts (a 600 ms long task before the re-raster timer), so a press at 700 ms answers only a question that could be read',
      xt.same && xt.hit && xt.firstWithQuestionMs != null && xt.firstWithQuestionMs <= xt.tickMs, JSON.stringify(xt));
  },
};

const runs = Object.entries(parts).map(([name, fn]) => { const rows = []; const row = (n, ok, x = '') => rows.push([n, ok, x]); let k = null;
  const run = (async () => { const t0 = Date.now(); k = await askKit(); const t1 = Date.now(); try { await fn(k, row); } finally { await k.close(); console.log(`  · part ${name}: booted in ${((t1 - t0) / 1000).toFixed(1)} s, rows ${((Date.now() - t1) / 1000).toFixed(1)} s`); } })();
  return { name, rows, run, kit: () => k }; });
const settled = await Promise.allSettled(runs.map((r) => r.run));
runs.forEach((r, i) => { for (const [n, ok, x] of r.rows) check(n, ok, x);
  if (settled[i].status === 'rejected') check(`${r.name} ran to its end`, false, String(settled[i].reason?.message ?? settled[i].reason).slice(0, 500)); });
const dialogs = runs.flatMap((r) => r.kit()?.dialogs ?? []), errs = runs.flatMap((r) => r.kit()?.errs ?? []);
check('no native dialogs at all', dialogs.length === 0, dialogs.join(' | '));
check('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
try { await browser.close(); } catch {}
done();
