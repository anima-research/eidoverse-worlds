// xr-confirm-probe — a question asked in a headset is answered in the headset: the wiring, in the gate. The client's yes/no
// asks went to the browser's confirm() (speech-to-text consent, log out, closing the door) or to the DOM centre card, neither
// of which an immersive session draws. Real client + IWER; the answers go through domQuadsPick, the same laser path the
// trigger uses, on the `ask` quad (xr/xrask.js).
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/xr-confirm-probe.mjs
// Two parts at once, each its own browser and owned world: the desk card's keys, turn and arm time (D, E1, E3, DS, DH: no
// row reads a frame, so three's loop is stopped), and in a headset the consent question (C), a text question on the VR
// keyboard (A, A6), the real callers (R1-R3) and a lock question cancelled after a newer drag (L1x). The rest of the
// matrix (A4, A5, Q, E2, E4, S1-S5, L, R4, X, XH, XS, XT) is test/labs/xr-confirm.lab.mjs, run by hand; the rules
// themselves are the headless confirmcenter, voiceconsent and lock-strength suites'.
// Every wait is on the page's own state (wait.ts until): the question on the quad, a promise settled, a quad shown.
// Mutations (must go red): in edit/confirmcenter.js confirmCenter, drop the `headset?.active()` branch (C, R); in
// xr/xrask.js, drop the text field's Escape (A6); in edit/writes.js, take the drag snapshot after the reply (L1x);
// confirmcenter.js arm()'s `clicked` returns armed(e) (DH, DH2); drop `!e.repeat` from Escape in onKey (E3); in arm()'s
// `spaced`, return on a repeat first (DS-DS4).
import { launchBrowser, checker, xrGLOrNa } from '../harness/probe-harness.mjs';
import { askKit } from '../harness/xr-ask-kit.mjs';
import { until, pause } from '../gate/wait.ts';
const C = checker(), { check, done } = C;
// ?xr=1 forces WebGL, software-rendered on a GPU-less host: every pixel costs, and no row reads one
const { browser, page } = await launchBrowser({ viewport: { width: 320, height: 180 } });
await xrGLOrNa('xr-confirm', page, C, () => browser.close());   // windows-latest: n/a; elsewhere H0

// each part's rows, checked in this order once every part has run
const parts = {
  async desk(k, check) {
    const { pg, dialogs, errs, install, S, ENTER, enterDown, enterUp, ESC, escDown, escUp, SP, spDown, spUp, R, settledR, askTitle, asked, inVR, outVR, stored, fresh, startConsent } = k;
    // no row here reads a frame (a desk card arms on a timer): three's loop stopped leaves the CPU to the headset parts
    await pg.evaluate(() => { globalThis.EW.renderer.setAnimationLoop(null); return true; });

    // D (review #359 1): the desk card keeps the keyboard. Focus sent elsewhere (another control, the canvas) comes back to
    // the card, so a real Escape still answers it and a walking key never reaches the body behind it; Tab stays on the card
    await install();
    await pg.evaluate(async () => { const { bus } = await import('./lib/base.js'); globalThis.__keys = 0; bus.on('key', () => { globalThis.__keys++; }); return true; });
    const d = {};
    await pg.evaluate(async () => globalThis.__px.track('d1', (await import('./lib/edit/confirmcenter.js')).confirmCenter({ title: 'Desk question' })));
    await S('D: the desk card is open', () => !!document.querySelector('#confirm-center'));
    await pg.evaluate(() => { const b = document.createElement('button'); b.id = 'probe-elsewhere'; b.textContent = 'elsewhere'; document.body.append(b); b.focus(); return true; });   // another control takes focus
    d.keys0 = await pg.evaluate(() => globalThis.__keys);
    await pg.keyboard.press('KeyW');
    d.keys1 = await pg.evaluate(() => globalThis.__keys);
    await pg.keyboard.press('Escape');
    await pg.evaluate(() => { document.querySelector('#probe-elsewhere')?.remove(); return true; });
    d.d1 = await settledR('d1', 'D: Escape answers the desk card').then(() => R('d1'), () => 'unsettled');
    await pg.evaluate(async () => globalThis.__px.track('d3', (await import('./lib/edit/confirmcenter.js')).askCenter({ title: 'Desk name' })));
    await S('D: the desk text card is open', () => !!document.querySelector('#confirm-center input'));
    d.tabs = [];
    for (let i = 0; i < 4; i++) { await pg.keyboard.press('Tab'); d.tabs.push(await pg.evaluate(() => !!document.activeElement?.closest?.('#confirm-center'))); }
    await pg.keyboard.press('Escape');
    d.d3 = await settledR('d3', 'D: Escape answers the desk text card').then(() => R('d3'), () => 'unsettled');
    console.log('  · D', JSON.stringify(d));
    check('D1 a desk card whose focus was taken elsewhere: a real Escape still answers it (no)', d.d1 === false, JSON.stringify(d));
    check('D2 …and a walking key pressed meanwhile never reaches the body', d.keys1 === d.keys0, JSON.stringify(d));
    check('D3 Tab walks the desk text card (field, Cancel, Save) and never leaves it', d.tabs.every(Boolean) && d.d3 === null, JSON.stringify(d.tabs));

    // D1–D3 hold while either of the card's two guards does (each covers for the other); D6 and D7 pin each one alone.
    // D6, a real key goes to the card wherever it was aimed (aimedElsewhere's `!e.isTrusted`): focus moved off the card
    // without a focusin reaching holdFocus (here a listener swallows it, as a page script may), and a walking key still
    // never reaches the body, a real Escape still answers. Mutation: drop `!e.isTrusted &&` from aimedElsewhere
    await pg.evaluate(async () => { globalThis.__swallow = (e) => e.stopImmediatePropagation(); addEventListener('focusin', globalThis.__swallow, true);
      globalThis.__px.track('d6', (await import('./lib/edit/confirmcenter.js')).confirmCenter({ title: 'Desk question' }));
      const b = document.createElement('button'); b.id = 'probe-elsewhere'; b.textContent = 'elsewhere'; document.body.append(b); b.focus(); return true; });
    const d6 = { away: await pg.evaluate(() => document.activeElement?.id ?? null), keys0: await pg.evaluate(() => globalThis.__keys) };
    await pg.keyboard.press('KeyW'); d6.keys1 = await pg.evaluate(() => globalThis.__keys);
    await pg.keyboard.press('Escape');
    d6.answer = await settledR('d6', 'D6: Escape answers the desk card').then(() => R('d6'), () => 'unsettled');
    await pg.evaluate(() => { removeEventListener('focusin', globalThis.__swallow, true); document.querySelector('#probe-elsewhere')?.remove(); return true; });
    if (d6.answer === 'unsettled') await pg.evaluate(async () => { (await import('./lib/edit/confirmcenter.js')).closeCenter(); return true; });
    check('D6 focus off the desk card with no focusin heard: a walking key still never reaches the body, and a real Escape answers (no)', d6.away === 'probe-elsewhere' && d6.keys1 === d6.keys0 && d6.answer === false, JSON.stringify(d6));
    // D7, focus taken off the card comes back to it (holdFocus): letters typed after a control elsewhere took focus go into
    // the card's field, never into that control (the chat line, a name field behind the card). Mutation: holdFocus returns
    // a no-op without listening
    await pg.evaluate(async () => { globalThis.__px.track('d7', (await import('./lib/edit/confirmcenter.js')).askCenter({ title: 'Desk name', value: '' }));
      const i = document.createElement('input'); i.id = 'probe-behind'; document.body.append(i); i.focus(); return true; });
    await pg.keyboard.type('ab');
    const d7 = await pg.evaluate(() => ({ behind: document.querySelector('#probe-behind')?.value ?? null, card: document.querySelector('#confirm-center input')?.value ?? null }));
    await pg.keyboard.press('Escape');
    d7.answer = await settledR('d7', 'D7: Escape answers the desk text card').then(() => R('d7'), () => 'unsettled');
    await pg.evaluate(() => { document.querySelector('#probe-behind')?.remove(); return true; });
    check('D7 letters typed after a control behind the desk text card took focus go into the card\'s field, not that control', d7.behind === '' && d7.card === 'ab' && d7.answer === null, JSON.stringify(d7));

    // D4 (review #359 10): the speech server's address, from the real caller (audio/ttsrow.js addEndpoint), is as long as
    // it is: main's prompt() had no limit, and a signed URL runs past 300 characters
    await pg.evaluate(async () => { const host = document.createElement('div'); host.id = 'probe-tts'; document.body.append(host); (await import('./lib/audio/ttsrow.js')).ttsSection(host); return true; });
    await S('D4: the voice list offers "add a speech server"', () => [...document.querySelectorAll('#probe-tts .vl-add')].some((r) => /speech server/.test(r.textContent)));
    await pg.evaluate(() => { [...document.querySelectorAll('#probe-tts .vl-add')].find((r) => /speech server/.test(r.textContent)).click(); return true; });
    await S('D4: the speech server is asked on the desk card', () => /speech server/i.test(document.querySelector('#confirm-center #cc-title')?.textContent ?? ''));
    const long = 'ws://127.0.0.1:8927/?sig=' + 'a'.repeat(300);
    await pg.evaluate(() => { const i = document.querySelector('#confirm-center input'); i.focus(); i.select(); return true; });
    await pg.keyboard.insertText(long);
    const typedLen = await pg.evaluate(() => document.querySelector('#confirm-center input')?.value.length ?? -1);
    await pg.keyboard.press('Escape');
    await pg.evaluate(() => { document.querySelector('#probe-tts')?.remove(); return true; });
    check('D4 a speech server address longer than 300 characters is typed whole into the desk card', typedLen === long.length, `${typedLen} of ${long.length}`);

    // D5 (cold read of #359's fixes): a question can't be answered in its first moment (confirmcenter.js ARM_MS). An Enter
    // that lands as the desk consent card appears was meant for what was there before (sending a chat line, a card that
    // just closed): on its focused Keep it off it was a remembered no that nobody gave. Ignored, not queued: the card stays
    // open, unanswered, and later answers only what is pressed then
    await pg.evaluate(async () => { const vc = await import('./lib/audio/voiceconsent.js'); globalThis.__d5key = null;
      addEventListener('keydown', (e) => { if (e.key === 'Enter' && globalThis.__d5key === null) globalThis.__d5key = Math.round(e.timeStamp - globalThis.__d5at); }, { capture: true, once: true });
      globalThis.__d5at = performance.now(); return globalThis.__px.track('d5', vc.ensureSttConsent()); });
    await pg.keyboard.press('Enter');   // at once: nothing waited on between the card appearing and the key
    const d5 = { ms: await pg.evaluate(() => globalThis.__d5key), early: await R('d5'), open: await pg.evaluate(() => /speech-to-text/i.test(document.querySelector('#confirm-center #cc-title')?.textContent ?? '')), stored: await stored() };
    if (d5.open) {
      await S('D5: the desk consent card can be answered now', () => document.querySelector('#confirm-center')?.dataset.armed !== undefined).catch(() => {});
      d5.armed = await R('d5');   // still unanswered once it can be: the early key was dropped, not kept for later
      await pg.keyboard.press('Escape');   // a dismissal: no for now, nothing remembered
      d5.after = await settledR('d5', 'D5: Escape answers the desk consent card').then(() => R('d5'), () => 'unsettled');
    }
    d5.storedAfter = await stored();
    console.log('  · D5', JSON.stringify(d5));
    check('D5 an Enter as the desk consent card appears answers nothing (the card stays open, sttConsent null)', d5.early === 'unsettled' && d5.open && d5.stored === null, JSON.stringify(d5));
    check('…and is not kept for later: once the card can be answered it is still unanswered, and Escape then is no for now, nothing stored', d5.armed === 'unsettled' && d5.after === false && d5.storedAfter === null, JSON.stringify(d5));
    if (d5.storedAfter !== null) await fresh();   // a remembered answer would skip every consent row below

    // E1 (cold read): Enter held down answers one desk card, never the next one in line. Its auto-repeat starts ~500 ms
    // later, past the next card's arm time, and lands on that card's home button (OK on a confirmCenter card)
    const deskArmed = (t) => S(`E1: the desk card "${t}" can be answered`, (src) => document.querySelector('#confirm-center #cc-title')?.textContent === src && document.querySelector('#confirm-center')?.dataset.armed !== undefined, t);
    await pg.evaluate(async () => { const C = await import('./lib/edit/confirmcenter.js'); globalThis.__px.track('e1a', C.confirmCenter({ title: 'Held A' })); globalThis.__px.track('e1b', C.confirmCenter({ title: 'Held B' })); return true; });
    await deskArmed('Held A'); await enterDown();
    await settledR('e1a', 'E1: the first card answered').catch(() => {});
    const e1 = { a: await R('e1a') };
    await deskArmed('Held B').catch(() => {});
    await enterDown(true); await enterDown(true); await enterUp();
    e1.b = await R('e1b');
    if (e1.b === 'unsettled') { await pg.keyboard.press('Escape'); await settledR('e1b', 'E1: Escape answers the second card').catch(() => {}); }
    console.log('  · E1', JSON.stringify(e1));
    check('E1 Enter held down answers the desk card it was pressed on (yes), and its auto-repeat never answers the next one', e1.a === true && e1.b === 'unsettled', JSON.stringify(e1));
    // E3 (cold review of the arm time): Escape held likewise dismisses one desk card, never the next one in line
    await pg.evaluate(async () => { const C = await import('./lib/edit/confirmcenter.js'); globalThis.__px.track('e3a', C.confirmCenter({ title: 'Esc A' })); globalThis.__px.track('e3b', C.confirmCenter({ title: 'Esc B' })); return true; });
    await deskArmed('Esc A'); await escDown();
    await settledR('e3a', 'E3: the first card dismissed').catch(() => {});
    const e3 = { a: await R('e3a') };
    await deskArmed('Esc B').catch(() => {});
    await escDown(true); await escDown(true); await escUp();
    e3.b = await R('e3b');
    if (e3.b === 'unsettled') { await pg.keyboard.press('Escape'); await settledR('e3b', 'E3: Escape dismisses the second card').catch(() => {}); }
    console.log('  · E3', JSON.stringify(e3));
    check('E3 Escape held down dismisses the desk card it was pressed on (no), and its auto-repeat never the next one', e3.a === false && e3.b === 'unsettled', JSON.stringify(e3));

    // DS (cold review of the press time): Space is the jump key, so it is often down as a card opens. Its first keydown
    // went to the page; its auto-repeat lands on the button the card focused, and Blink clicks that button at the keyup
    // (a trusted click, detail 0). That press began before the card was there: let go once the card can be answered, it
    // answers nothing. Real keys (CDP), the three shapes of card: confirmCenter (OK focused), the consent question (Keep it off
    // focused: a remembered no), the lock question (✓ Move anyway focused: a write through the lock).
    // Mutation: confirmcenter.js arm()'s `spaced` ignores repeats (`if (e.repeat) return;` first)
    const deskOpen = (kind) => pg.evaluate(async (k) => {
      const C = await import('./lib/edit/confirmcenter.js'), vc = await import('./lib/audio/voiceconsent.js');
      const p = k === 'confirm' ? C.confirmCenter({ title: 'Log out?' })
        : k === 'lock' ? C.chooseCenter({ title: 'This thing is locked', choices: [{ v: 'through', label: '✓ Move anyway' }, { v: 'cancel', label: '✕ Cancel' }, { v: 'unlock', label: '🔓 Unlock, then Move' }], cancel: 'cancel' })
        : vc.ensureSttConsent();
      return globalThis.__px.track('ds', p);
    }, kind);
    const deskCanAnswer = () => pg.evaluate(() => document.querySelector('#confirm-center')?.dataset.armed !== undefined);
    // the OS's auto-repeat (~30 a second) until the card can be answered, and one more
    const repeatUntilArmed = async () => { let n = 0; for (; n < 600 && !(await deskCanAnswer()); n++) { await spDown(true); await pause('the OS auto-repeat cadence of a held key', 30); } await spDown(true); return n; };
    const closeDesk = () => pg.evaluate(async () => { (await import('./lib/edit/confirmcenter.js')).closeCenter(); return true; });
    for (const [tag, kind] of [['DS', 'confirm'], ['DS2', 'consent'], ['DS3', 'lock']]) {
      await pg.evaluate(() => { document.activeElement?.blur?.(); return true; });
      await spDown();   // the first keydown: the page's (a jump)
      await deskOpen(kind);
      const ds = { repeats: await repeatUntilArmed(), focused: await pg.evaluate(() => document.activeElement?.textContent ?? null) };
      await spUp(); await pause('the row is that nothing answers: a click the keyup fired has had time to land', 150);
      Object.assign(ds, { answer: await R('ds'), open: await pg.evaluate(() => !!document.querySelector('#confirm-center')), stored: await stored() });
      console.log(`  · ${tag}`, JSON.stringify(ds));
      check(`${tag} Space held from before a desk card (${ds.focused} focused) and let go once it can be answered answers nothing${kind === 'consent' ? ' (sttConsent null)' : ''}`,
        ds.repeats > 0 && ds.answer === 'unsettled' && ds.open && (kind !== 'consent' || ds.stored === null), JSON.stringify(ds));
      await closeDesk();
      if ((await stored()) !== null) await fresh();   // each row starts never asked
    }
    // the control: a Space begun on a card once it can be answered, held a moment (repeats), is its answer
    { await deskOpen('confirm');
      await S('DS: the control card can be answered', () => document.querySelector('#confirm-center')?.dataset.armed !== undefined);
      await spDown(); await spDown(true); await spDown(true); await spUp();
      const dsc = await settledR('ds', 'DS: a Space begun on the card answers it').then(() => R('ds'), () => 'unsettled');
      check('…while a Space begun on the card once it can be answered, held a moment, is its answer (yes)', dsc === true, JSON.stringify(dsc));
      await closeDesk();
    }
    // DS4: the same held Space, and meanwhile a real mouse press on the consent card's Turn on, let go off it (the way a
    // person takes back a click: nothing clicked). The press focused Turn on, so Space's keyup clicks it: the click is
    // still the held Space's, begun before the card, not the mouse's
    { await pg.evaluate(() => { document.activeElement?.blur?.(); return true; });
      await spDown(); await deskOpen('consent');
      const ds4 = { repeats: await repeatUntilArmed() };
      const at = (sel) => pg.evaluate((s) => { const el = [...document.querySelectorAll('#confirm-center button, #confirm-center #cc-title')].find((b) => new RegExp(s, 'i').test(b.textContent)); const r = el?.getBoundingClientRect(); return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; }, sel);
      const on = await at('^turn on$'), off = await at('speech-to-text');
      await pg.mouse.move(on.x, on.y); await pg.mouse.down(); await pg.mouse.move(off.x, off.y); await pg.mouse.up();
      ds4.afterMouse = await R('ds');
      await spDown(true); await spDown(true);
      ds4.focused = await pg.evaluate(() => document.activeElement?.textContent ?? null);
      await spUp(); await pause('the row is that nothing answers: a click the keyup fired has had time to land', 150);
      Object.assign(ds4, { answer: await R('ds'), stored: await stored() });
      console.log('  · DS4', JSON.stringify(ds4));
      check('DS4 Space held from before the consent card, a mouse press on Turn on let go off it, then Space let go: answers nothing (sttConsent null)',
        ds4.afterMouse === 'unsettled' && ds4.answer === 'unsettled' && ds4.stored === null, JSON.stringify(ds4));
      await closeDesk();
      if ((await stored()) !== null) await fresh();   // a remembered answer would skip every consent row below
    }

    // DH: the same on the desk, with a mouse: a press begun inside the card's ARM_MS and let go after it answers nothing.
    // The notice's Close and consent's Turn on don't share a spot on the desk (the consent card is taller), so the press is
    // put on Turn on; the events are a real mouse's (pointerdown, mousedown … pointerup, mouseup, click), spun in one task.
    // The card times a press by the moment its event was created (inputAt). When the consent card opens, it takes focus,
    // and the focusin event fires right away. That first focusin is the moment the card opened.
    const deskHeld = async (tag, down, up) => {
      await fresh();
      await pg.evaluate(async () => globalThis.__px.track('dn', (await import('./lib/edit/confirmcenter.js')).confirmCenter({ title: 'From a moderator', body: 'warned you', ok: 'I understand', cancel: 'Close' })));
      await S(`${tag}: the desk notice can be answered`, () => document.querySelector('#confirm-center')?.dataset.armed !== undefined);
      await startConsent();
      const h = await pg.evaluate(({ down, up }) => {
        const at = {};
        const mouse = (b, phase) => { const r = b.getBoundingClientRect(), init = { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true, cancelable: true, composed: true, pointerType: 'mouse', isPrimary: true, pointerId: 1 };
          const seq = phase === 'down' ? [['pointerdown', PointerEvent], ['mousedown', MouseEvent]] : [['pointerup', PointerEvent], ['mouseup', MouseEvent], ['click', PointerEvent]];
          for (const [type, E] of seq) { const e = new E(type, { ...init, detail: 1 }); at[type] = e.timeStamp; b.dispatchEvent(e); } };
        let t0 = null; const opened = (e) => { if (t0 === null && e.target.closest?.('#confirm-center')) t0 = e.timeStamp; };
        addEventListener('focusin', opened, true);
        const close = document.querySelector('#confirm-center .cc-no'); mouse(close, 'down'); mouse(close, 'up');   // Close: the notice
        removeEventListener('focusin', opened, true);
        if (t0 === null) return { opened: false };
        const spin = (ms) => { while (performance.now() - t0 < ms) { /* */ } };
        spin(down); const b = [...document.querySelectorAll('#confirm-center button')].find((x) => /turn on/i.test(x.textContent));
        if (b) mouse(b, 'down'); const pressed = at.pointerdown;
        spin(up); if (b) mouse(b, 'up');
        return { opened: true, under: b?.textContent ?? null, downMs: Math.round(pressed - t0), upMs: Math.round(at.click - t0) };
      }, { down, up });
      Object.assign(h, { notice: await R('dn'), consent: await R('cr'), stored: await stored() });
      console.log(`  · ${tag}`, JSON.stringify(h));
      await pg.evaluate(async () => { (await import('./lib/edit/confirmcenter.js')).closeCenter(); return true; });
      return h;
    };
    for (const [tag, down, up] of [['DH', 300, 470], ['DH2', 120, 470]]) {
      const h = await deskHeld(tag, down, up), onTurnOn = h.notice === false && h.under === 'Turn on' && h.upMs >= 450;
      if (!h.opened || h.downMs < 450) check(`${tag} a mouse press begun ${down} ms after the desk notice went and let go at ${up} never answers the consent card (sttConsent null)`,
        onTurnOn && h.consent === 'unsettled' && h.stored === null, JSON.stringify(h));
      else check(`${tag} the test machine was slow, so the press began at ${h.downMs} ms instead of ${down}. A press that begins after the arm time answers the consent card (sttConsent true)`,
        onTurnOn && h.consent === true && h.stored === true, JSON.stringify(h));
    }
  },
  async headset(k, check) {
    const { pg, dialogs, errs, install, S, ENTER, enterDown, enterUp, ESC, escDown, escUp, SP, spDown, spUp, R, settledR, askTitle, asked, inVR, outVR, stored, fresh, startConsent } = k;
    await inVR();

    // C: the guarded action — turning on speech-to-text asks for consent first (audio/voiceconsent.js)
    await pg.evaluate(async () => globalThis.__px.track('c', (await import('./lib/audio/voiceconsent.js')).ensureSttConsent()));
    await asked(/speech-to-text/, 'the consent question is on the ask quad');
    const c = await pg.evaluate(() => ({ state: globalThis.__px.ask.xrAskState(), quadOpen: globalThis.__px.dq.domQuadOpen('ask'), settledEarly: globalThis.__r.c }));
    // on main the native confirm() was dismissed: a silent "no", settled before the question could be read
    c.hit = await pg.evaluate(() => globalThis.__px.press(/turn on/i));
    await settledR('c', 'the consent question answered');
    Object.assign(c, await pg.evaluate(async () => ({ settled: globalThis.__r.c, consented: (await import('./lib/audio/voiceconsent.js')).sttConsented(), after: globalThis.__px.ask.xrAskState(), quadAfter: globalThis.__px.dq.domQuadOpen('ask') })));
    console.log('  · C', JSON.stringify(c));
    check('C1 in a headset, the speech-to-text consent question rides the ask quad', /speech-to-text/i.test(c.state?.title ?? '') && c.quadOpen, JSON.stringify(c.state));
    check('C2 …and waits for an answer (no native dialog quietly answering it)', c.settledEarly === 'unsettled' && !dialogs.some((d) => /^confirm/.test(d)), dialogs.join(' | '));
    check('C3 the trigger on its yes button answers yes, and the consent is recorded', c.hit && c.settled === true && c.consented === true, JSON.stringify({ hit: c.hit, settled: c.settled, consented: c.consented }));
    check('C4 …and the quad goes away', c.after === null && !c.quadAfter);

    // A: a few words asked in a headset (askCenter: the speech-server address, a blueprint's name) — typed on the VR keyboard.
    // First the keyboard's own place on the arc, before a text question moves it under the question
    const kbPose0 = await pg.evaluate(() => { const { dq, pose } = globalThis.__px; dq.domQuadShow('keyboard', true); const p = pose(); dq.domQuadShow('keyboard', false); return p; });
    await pg.evaluate(async () => globalThis.__px.track('a', (await import('./lib/edit/confirmcenter.js')).askCenter({ title: 'Name it', value: '', ok: 'Save' })));
    await asked(/Name it/, 'the text question is on the ask quad');
    const a = await pg.evaluate(() => ({ askState: globalThis.__px.ask.xrAskState(), input: !!globalThis.__px.input() }));
    if (a.input) {
      await pg.evaluate(() => globalThis.__px.pull('ask', globalThis.__px.input()));
      a.kbOpen = await S('the VR keyboard opens for the field', () => globalThis.__px.dq.domQuadOpen('keyboard')).catch(() => false);
      // where the two quads sit (they overlapped on the arc, and the question covered ⌫ and ⏎)
      a.layout = await pg.evaluate(async () => { const THREE = await import('three'); const { dq } = globalThis.__px;
        return Object.fromEntries(['ask', 'keyboard'].map((id) => { const m = dq.domQuadMesh(id); if (!m) return [id, null]; m.updateMatrixWorld(true); const p = new THREE.Vector3(); m.getWorldPosition(p); return [id, { p: p.toArray().map((x) => +x.toFixed(3)), w: +m.geometry.parameters.width.toFixed(3), h: +m.geometry.parameters.height.toFixed(3) }]; })); });
      a.keys = [];
      for (const [k, want] of [['h', 'h'], ['i', 'hi']]) { a.keys.push(await pg.evaluate((x) => globalThis.__px.key(x), k)); await S(`the field reads "${want}"`, (w) => globalThis.__px.input()?.value === w, want).catch(() => {}); }
      a.typed = await pg.evaluate(() => globalThis.__px.input()?.value ?? null);
      a.keys.push(await pg.evaluate(() => globalThis.__px.key('⏎')));
      await settledR('a', 'the text question answered').catch(() => {});
    }
    Object.assign(a, await pg.evaluate(() => ({ words: globalThis.__r.a, askAfter: globalThis.__px.ask.xrAskState(), kbPose1: globalThis.__px.pose(), card: !!document.querySelector('#confirm-center') })));
    console.log('  · A', JSON.stringify(a));
    check('A1 a few words asked in a headset show a text field on the ask quad', a.input && /Name it/.test(a.askState?.title ?? ''), JSON.stringify(a.askState));
    check('A2 …the trigger on it opens the VR keyboard, and its keys and ⏎ answer it', a.kbOpen && a.words === 'hi', JSON.stringify({ kb: a.kbOpen, words: a.words, keys: a.keys, typed: a.typed }));
    check('A3 …and nothing was left on the desk card nobody could see', !a.card && a.askAfter === null);
    check('K1 after a text question the keyboard is back at its own place', !!kbPose0 && JSON.stringify(kbPose0) === JSON.stringify(a.kbPose1), JSON.stringify({ before: kbPose0, after: a.kbPose1 }));


    // A6 (#386 review, auto-review 4): Escape on a keyboard in the headset question's text field (focused as it opens) is
    // the question's Cancel, as Escape on its buttons is; held in the field, it was swallowed and the question stayed
    await pg.evaluate(async () => globalThis.__px.track('a6', (await import('./lib/edit/confirmcenter.js')).askCenter({ title: 'Escape me', value: 'kept' })));
    await asked(/Escape me/, 'A6: the text question is on the ask quad');
    await S('A6: its field has the focus', () => document.activeElement === globalThis.__px.input());
    await pg.keyboard.press('Escape');
    const a6 = await settledR('a6', 'A6: Escape answers the text question').then(() => R('a6'), () => 'unsettled');
    const a6open = await askTitle();
    if (a6 === 'unsettled') { await pg.evaluate(() => globalThis.__px.press(/^cancel$/i)); await settledR('a6', 'A6: answered by its Cancel').catch(() => {}); }
    check('A6 Escape in the headset text field dismisses the question (null), as its Cancel does', a6 === null && a6open === null, JSON.stringify({ a6, a6open }));

    // ---- the lock question in line behind another (review #359 14, 15): it may be answered long after it was asked ----
    const req = (verb, args) => pg.evaluate(async ([v, a]) => { const r = await (await import('./lib/net.js')).sendRequest(v, a); return { ok: r.ok, refused: r.refused?.code ?? null, ids: r.ids ?? null }; }, [verb, args]);
    // the authority mints a thing's id: '$lkp' is the request's placeholder, and the page keeps the id it became (__lk)
    const made = await req('create', { id: '$lkp', components: { transform: { pos: [3, 0, 3], q: [0, 0, 0, 1], scale: [1, 1, 1] }, label: 'lock probe' } });
    const LK = made.ids?.$lkp ?? null;
    await pg.evaluate((id) => { globalThis.__lk = id; return true; }, LK);
    const lockedNow = () => pg.evaluate(async () => !!(await import('./lib/edit/writes.js')).compsOf(globalThis.__lk)?.lock);
    const lk0 = await req('set', { id: LK, component: 'lock', value: true });
    await S('L: the lock is in the fold', async () => !!(await import('./lib/edit/writes.js')).compsOf(globalThis.__lk)?.lock).catch(() => {});
    // a move of the locked thing, through edit/writes.js send (its revert counted: what a cancelled gesture runs)
    const move = (name, x) => pg.evaluate(async ([n, px]) => { globalThis.__reverts = 0; const E = await import('./lib/edit/writes.js');
      return globalThis.__px.track(n, E.sendOps([{ verb: 'set', args: { id: globalThis.__lk, component: 'transform', value: { pos: [px, 0, 3], q: [0, 0, 0, 1], scale: [1, 1, 1] } } }], { what: 'move the lock probe', expect: false, revert: () => { globalThis.__reverts++; E.revertPose(globalThis.__lk); } }).then((r) => r.ok)); }, [name, x]);

    // L1x (auto-review 1): a newer drag sent while the locked reply is still on its way, then the question cancelled. The
    // drag goes out from the write's own edit-sending, a microtask later: the request is on the wire, its reply is not back
    await pg.evaluate(async () => { const { bus } = await import('./lib/base.js'), N = await import('./lib/net.js'); globalThis.__l1x = 'armed';
      if (!globalThis.__l1xOn) { globalThis.__l1xOn = true; bus.on('edit-sending', () => { if (globalThis.__l1x !== 'armed') return; globalThis.__l1x = 'sent'; queueMicrotask(() => N.sendDrag(globalThis.__lk, [5, 0, 3], 0)); }); }
      return true; });
    await move('m1x', 4);
    await asked(/locked/, 'L1x: the lock question is asked').catch(() => {});
    await pg.evaluate(() => globalThis.__px.press(/cancel/i));
    await settledR('m1x', 'L1x: the move settled').catch(() => {});
    const l1x = { drag: await pg.evaluate(() => globalThis.__l1x), moved: await R('m1x'), reverts: await pg.evaluate(() => globalThis.__reverts) };
    check('L1x a drag of the thing sent while the locked reply was on its way is newer than the write: the question cancelled, the thing is left to that drag (no revert)', l1x.drag === 'sent' && l1x.moved === false && l1x.reverts === 0, JSON.stringify(l1x));

    // ---- the real callers in a headset (review #359 12, 13): each one's question rides the ask quad, nothing native ----
    const nDialogs = dialogs.length;
    // speech server (audio/ttsrow.js addEndpoint → askCenter)
    await pg.evaluate(async () => { const host = document.createElement('div'); host.id = 'probe-tts'; document.body.append(host); (await import('./lib/audio/ttsrow.js')).ttsSection(host); return true; });
    await S('R1: the voice list offers "add a speech server"', () => [...document.querySelectorAll('#probe-tts .vl-add')].some((r) => /speech server/.test(r.textContent)));
    await pg.evaluate(() => { [...document.querySelectorAll('#probe-tts .vl-add')].find((r) => /speech server/.test(r.textContent)).click(); return true; });
    const r1 = await asked(/speech server/, 'R1: the speech server is asked on the ask quad').then(() => true, () => false);
    if (r1) { await pg.evaluate(() => globalThis.__px.press(/^cancel$/i)); await S('R1: answered', () => !globalThis.__px.ask.xrAskState()); }
    await pg.evaluate(() => { document.querySelector('#probe-tts')?.remove(); return true; });
    check('R1 in a headset, adding a speech server asks for its address on the ask quad', r1, dialogs.slice(nDialogs).join(' | '));

    // closing the door with people here who have no role (ui/rolespanels.js → confirmCenter's headset branch); two stand-ins
    // for people present, as net.js identities holds them. (review #359 6) one more arrives while it is asked: asked again
    await pg.evaluate(async () => { const n = await import('./lib/net.js'); n.identities.set('probe-peer-1', 'u-probe-guest-1');
      const host = document.createElement('div'); host.id = 'probe-door'; document.body.append(host); (await import('./lib/ui/rolespanels.js'))._test.paintAccess(host); return true; });
    const door0 = await pg.evaluate(async () => JSON.stringify((await import('./lib/net.js')).replica.st?.entities?.['@world']?.c?.access ?? null));
    await pg.evaluate(() => { document.querySelector('#probe-door button[data-door="invite-only"]').click(); return true; });
    const r2 = await asked(/close the door/, 'R2: the door question is on the ask quad').then(() => true, () => false);
    const r2body = await pg.evaluate(() => globalThis.__px.ask.xrAskState()?.body ?? null);
    const r2why = r2 ? null : await pg.evaluate(async () => { const n = await import('./lib/net.js'); const b = document.querySelector('#probe-door button[data-door="invite-only"]'); return { rights: n.net.myRights, you: n.net.you, ids: [...n.identities], btn: b ? { disabled: b.disabled, on: b.className } : null }; });
    check('R2 in a headset, closing the door on someone with no role asks on the ask quad, counting them', r2 && /^1 person /.test(r2body ?? ''), JSON.stringify({ r2body, r2why, dialogs: dialogs.slice(nDialogs) }));
    let r2again = null;
    if (r2) {
      await pg.evaluate(async () => { (await import('./lib/net.js')).identities.set('probe-peer-2', 'u-probe-guest-2'); return true; });
      await pg.evaluate(() => globalThis.__px.press(/close it/i));
      r2again = await S('R2: asked again, or the door question gone', () => { const st = globalThis.__px.ask.xrAskState(); return st ? (st.live !== false && st.body) : 'gone'; }).catch(() => null);
      if (r2again && r2again !== 'gone') await pg.evaluate(() => globalThis.__px.press(/keep it open/i));
    }
    const door1 = await pg.evaluate(async () => JSON.stringify((await import('./lib/net.js')).replica.st?.entities?.['@world']?.c?.access ?? null));
    await pg.evaluate(async () => { const n = await import('./lib/net.js'); n.identities.delete('probe-peer-1'); n.identities.delete('probe-peer-2'); document.querySelector('#probe-door')?.remove(); return true; });
    check('…and a second person arriving while it was asked is asked about again (2 people), the door still open after Keep it open', /^2 people /.test(r2again ?? '') && door1 === door0, JSON.stringify({ r2again, door0, door1 }));

    // log out (ui/ui-menu.js logOut → confirmCenter): the menu's own action, as a signed-in person has it
    await pg.evaluate(async () => { (await import('./lib/base.js')).CONFIG.authed = true; (await import('./lib/ui/actions.js')).get('menu:login').run(); return true; });
    const r3 = await asked(/log out/, 'R3: the log out question is on the ask quad').then(() => true, () => false);
    if (r3) { await pg.evaluate(() => globalThis.__px.press(/^stay$/i)); await S('R3: answered', () => !globalThis.__px.ask.xrAskState()); }
    await pg.evaluate(async () => { (await import('./lib/base.js')).CONFIG.authed = false; return true; });
    check('R3 in a headset, Log out asks on the ask quad (Stay keeps you here)', r3, dialogs.slice(nDialogs).join(' | '));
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
