// vrmic-probe — ask for the microphone BEFORE VR, so voice works inside the headset (client/lib/xr/vrmic.js). The real
// client, ?xr=1, an IWER session entered through the REAL visor (#xrbtn) and the real voice transport. Only the browser's
// permission boundary is driven: navigator.permissions.query answers what the probe says, and getUserMedia is counted
// (and, for the in-VR case, held open the way an unanswerable prompt holds it).
//   prompt   — the step appears and nothing enters; Allow → getUserMedia ONCE, its tracks stopped, the mic still OFF;
//              then "Enter VR" (a fresh click) → a session
//   in VR    — the ring's mic with the permission open and the request hanging: after vrmic.TRY_MS the intent is
//              retracted, a head-locked note says why, a flag is set; exactly one acquisition was attempted
//   exit     — unaffected (the session ends and the page answers), the note is gone, the flat page then asks
//   late     — the hung request finally resolves after the retraction: the device is stopped, never published
// The decisions themselves (granted and denied go straight in, an unanswered Allow still offers "Enter VR", a late
// answer's tracks stopped) are the gated vrmic-exec's, on the shipped vrmic.js with a fake clock; this file is the part
// only a browser shows: the real visor, getUserMedia's real tracks, the note's plate on the camera, a real exit.
// Mutations, each seen red (12-06): in vrmic.js, don't stop the Allow's tracks (Allow: every track stopped); hang the
// note on the camera's parent (head-locked); skip quadMaterial on the plate (the colour-material row); skip retract()
// (the intent retracted, late); skip setPending(true) (the flag, the flat page's ask); the try's race resolves 'settled'
// (the timeout row).
// Run one headless browser at a time; clouds are forced off before boot here.
//   bun test/client/vrmic-probe.mjs [--shots <dir>]      (SHOT_BASE=160 numbers the shots)
import { launchBrowser, ownedWorld, checker, iwerInit, noWebGL2 } from '../harness/probe-harness.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { pause, tryUntil } from '../gate/wait.ts';

const { check, na, done } = checker();
const shotDir = (() => { const i = process.argv.indexOf('--shots'); return i > 0 ? process.argv[i + 1] : null; })();
let shotN = Number(process.env.SHOT_BASE ?? 160);
if (shotDir) mkdirSync(shotDir, { recursive: true });

// mic: fake device + the context's permission granted, so a REAL getUserMedia succeeds; what the PAGE reads as the
// permission state is the probe's stub. vrMicChoice: null — this probe drives the step the harness otherwise pre-answers.
const { browser, page } = await launchBrowser({ mic: true, vrMicChoice: null });
const noGL = await noWebGL2(page);
if (noGL && process.platform === 'win32') {   // windows-latest's gap, as in xr-confirm: every row is n/a, with the reason
  na('vrmic (every row: an ?xr=1 boot)', `${noGL}: an ?xr=1 boot forces WebGL 2, so nothing here can run`);
  console.log(`OPTIONAL vrmic: n/a: ${noGL}`);   // run.ts lists it under "optional, not run"
  await browser.close(); done(` (${noGL})`);
}
// Linux and macOS have the context: losing it there is a FAIL, so the gate can't pass this suite with zero rows
check('H0 precondition: this host gives a page the WebGL 2 context an ?xr=1 boot forces', !noGL, noGL);
if (noGL) { await browser.close(); done(); }
const world = await ownedWorld({ env: { SKIP_OPT_SWEEP: '1', VOICE_TRANSPORT: 'sfu' } });   // a real SFU leg, so the ring's press reaches getUserMedia
const pg = await page();
const ev = (fn, arg) => Promise.race([pg.evaluate(fn, arg),
  new Promise((_, rej) => setTimeout(() => rej(new Error('page main thread pinned for 60 s')), 60000))]);
const shot = async (name, opts = {}) => { if (!shotDir) return; const f = `${shotDir}/${shotN++}-${name}.png`; await pg.screenshot({ path: f, ...opts }); console.log(`  · shot ${f}`); };
const saveUrl = (name, url) => { if (!shotDir || !url) return; const f = `${shotDir}/${shotN++}-${name}.png`; writeFileSync(f, Buffer.from(url.split(',')[1], 'base64')); console.log(`  · shot ${f}`); };

await iwerInit(pg, { cloud: 'off' });   // THE SKY GUARD, before boot
await pg.addInitScript(() => {
  if (window.__probe) return;
  if (!window.__iwerDevice) { window.__probe = { fatal: 'IWER did not load' }; return; }
  const P = window.__probe = { grants: 0, perm: 'granted', gum: 0, hang: false, held: [], streams: [] };
  const real = navigator.xr.requestSession.bind(navigator.xr);
  navigator.xr.requestSession = async (...a) => { const s = await real(...a); P.grants++; return s; };
  // the permission boundary: what the page READS (never what the browser enforces — the context grants the device)
  const q = navigator.permissions.query.bind(navigator.permissions);
  navigator.permissions.query = async (d) => {
    if (d?.name !== 'microphone') return q(d);
    const st = new EventTarget(); Object.defineProperty(st, 'state', { get: () => P.perm }); return st;
  };
  const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = (c) => {
    P.gum++;
    const go = () => gum(c).then((s) => { P.streams.push(s); return s; });
    if (!P.hang) return go();
    return new Promise((res, rej) => P.held.push({ release: () => go().then(res, rej) }));   // a prompt nobody can see
  };
});
const errs = [];
pg.on('pageerror', (e) => errs.push(String(e)));
pg.on('dialog', (d) => d.dismiss().catch(() => {}));

const presenting = () => ev(() => !!globalThis.EW?.renderer?.xr?.isPresenting);
const endSession = async (label) => {
  const t0 = Date.now();
  await pg.evaluate(() => { window.__iwerDevice.activeSession?.end(); });
  let ok = false;   // EXIT IS SLOW HEADLESS, NOT HUNG (xr-quad-colour-probe): wait for the page to answer again
  while (!ok && Date.now() - t0 < 180000) ok = await Promise.race([pg.evaluate(() => !window.__iwerDevice.activeSession && !globalThis.EW?.renderer?.xr?.isPresenting), new Promise((res) => setTimeout(() => res(false), 5000))]);
  const s = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`  · ${label}: session ended, page answering after ${s} s`);
  return { ok, s };
};
const card = () => ev(() => { const c = document.getElementById('vrmic'); return c ? { title: c.querySelector('#vrmic-title')?.textContent, text: c.querySelector('.vrmic-body')?.textContent.replace(/\s+/g, ' ').trim(), btns: [...c.querySelectorAll('button')].map((b) => b.textContent.trim()) } : null; });
const P = () => ev(() => ({ grants: window.__probe.grants, gum: window.__probe.gum, held: window.__probe.held.length,
  choice: localStorage.getItem('ew-vr-mic-choice'), pending: localStorage.getItem('ew-vr-mic-pending'), vrmic: { ...globalThis.__vrmic, noteCanvas: undefined, noteMesh: undefined } }));
const mic = () => ev(async () => { const [M, S] = await Promise.all([import('./lib/audio/micstate.js'), import('./lib/audio/voicesfu.js')]); return { micOn: M.micOn(), wanted: S.sfuMicWanted(), sfuOn: S.sfuMicOn() }; });
const clickVisor = () => ev(() => document.querySelector('#xrbtn').click());

try {
  await pg.goto(`${world.origin}/?world=staging&name=vrmicprobe&key=${world.key}&xr=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await pg.waitForFunction(() => { const b = document.querySelector('#xrbtn'); return !!b && getComputedStyle(b).display !== 'none'; }, null, { timeout: 90000 }).catch(() => {});
  await pg.waitForFunction(() => typeof window.__sfuMic === 'function' && window.relayDiag?.()?.connectionState != null, null, { timeout: 60000 }).catch(() => {});   // the voice lane is the one the ring talks through
  const boot = await ev(() => ({ xrbtn: !!document.querySelector('#xrbtn'), fatal: window.__probe?.fatal ?? null, sfu: typeof window.__sfuMic, diag: window.relayDiag?.() ?? null, absent: !!window.__voiceRelayAbsent }));
  check('booted: visor, IWER, the voice lane with a live connection', boot.xrbtn && !boot.fatal && boot.sfu === 'function' && !boot.absent && boot.diag?.connectionState != null, JSON.stringify(boot));
  if (!boot.xrbtn) throw new Error('boot gate failed');
  check('mic is off by default', (await mic()).micOn === false, JSON.stringify(await mic()));
  // the privacy row's witness, three ways: a call of window.__sfuMic (the toggle's entry), a 5 ms tick of the intent or
  // the mic on (the end state alone misses one the voice gate drops: voicesfu.js sfuPublish), and getUserMedia's count
  // (exactly one, the Allow's own). relayMic and an imported sfuMic(true) skip the wrap: one held for a tick shows in the
  // tick (10beb0846's mutant, red as wanted: true and seen 3); one retracted inside 5 ms with no stream yet never asked
  // for the device, and one that asks is the second getUserMedia (bot #453 2)
  await ev(async () => { const [M, S] = await Promise.all([import('./lib/audio/micstate.js'), import('./lib/audio/voicesfu.js')]), P = window.__probe;
    P.onAsks = 0; P.onSeen = 0; { const f = window.__sfuMic; if (f) window.__sfuMic = (...a) => { P.onAsks++; return f(...a); }; }
    setInterval(() => { if (S.sfuMicWanted() || M.micOn()) P.onSeen++; }, 5); });

  // ── prompt, never asked: the 2D step ──
  await ev(() => { window.__probe.perm = 'prompt'; localStorage.removeItem('ew-vr-mic-choice'); });
  await clickVisor();
  await pg.waitForFunction(() => !!document.querySelector('#vrmic [data-act=allow]'), null, { timeout: 10000, polling: 100 }).catch(() => {});
  await pause('the step holds the way in: no session may start while it is up', 1500);
  { const p = await P(); const c = await card();
    check('prompt: the step appears ("Voice in VR?", Allow / Not now) and nothing enters yet',
      c?.title === 'Voice in VR?' && c.btns.join('|') === 'Allow microphone|Not now' && p.grants === 0 && p.gum === 0, JSON.stringify({ p, c })); }
  await shot('vrmic-step-voice-in-vr');
  await ev(() => document.querySelector('#vrmic [data-act=allow]').click());
  // the Allow done (its card offers "Enter VR") BEFORE the witness's window opens, or the window can close before it (bot #453 11)
  const allowDone = await pg.waitForFunction(() => !!document.querySelector('#vrmic [data-act=enter]'), null, { timeout: 15000, polling: 100 }).then(() => true, () => false);
  await tryUntil('a turn-on after the Allow shows in the witness (none should)', () => ev(() => window.__probe.onAsks + window.__probe.onSeen > 0 || null), { ms: 1000 });
  { const p = await P(); const c = await card(); const m = await mic();
    const on = await ev(() => ({ asks: window.__probe.onAsks, seen: window.__probe.onSeen }));
    const tracks = await ev(() => window.__probe.streams.flatMap((s) => s.getTracks().map((t) => t.readyState)));
    check('Allow: getUserMedia called exactly once', p.gum === 1, JSON.stringify(p));
    check('Allow: every track it returned is stopped', tracks.length > 0 && tracks.every((s) => s === 'ended'), JSON.stringify(tracks));
    check('Allow: the mic is still OFF (permission is not consent to speak): never asked on, never seen on',
      allowDone && p.vrmic.lastAsk?.ok === true && on.asks === 0 && on.seen === 0 && m.micOn === false && m.wanted === false && m.sfuOn === false, JSON.stringify({ allowDone, m, on, lastAsk: p.vrmic.lastAsk }));
    check('Allow: the step says so and offers "Enter VR"; the choice is remembered', /does not turn it on/.test(c?.text ?? '') && c?.btns.join('|') === 'Enter VR' && p.choice === 'allow', JSON.stringify({ c, choice: p.choice }));
    check('Allow: still no session (the prompt spent the gesture; entry waits for the fresh click)', p.grants === 0, JSON.stringify(p)); }
  await shot('vrmic-step-allowed-enter-vr');
  await ev(() => document.querySelector('#vrmic [data-act=enter]').click());
  await pg.waitForFunction(() => window.__probe.grants >= 1, null, { timeout: 30000, polling: 250 }).catch(() => {});
  { const p = await P(); check('"Enter VR": a session, and the step is gone', p.grants === 1 && !(await card()), JSON.stringify(p)); }
  await pg.waitForFunction(() => !!globalThis.EW?.renderer?.xr?.isPresenting, null, { timeout: 30000, polling: 250 }).catch(() => {});

  // ── in VR: the ring's mic with the permission open and the request hanging ──
  await ev(() => { window.__probe.perm = 'prompt'; window.__probe.hang = true; });
  const gumBefore = (await P()).gum;
  // the ring's own action; the page itself times the try (a host clock would add its own waits: with a 1 s try it
  // still read >= 6 s on a loaded host, 12-06). bus.emit returns at once whatever the handler does, so "the press returns
  // at once" was no row (cut 12-07); a try that waits on the hanging request is the timeout row's red below
  await ev(async () => {
    const at = performance.now(); globalThis.__tryMs = null;
    const iv = setInterval(() => { if (globalThis.__vrmic?.lastTry) { globalThis.__tryMs = performance.now() - at; clearInterval(iv); } }, 20);
    (await import('./lib/base.js')).bus.emit('xr:mic');
  });
  const TRY_MS = await ev(async () => (await import('./lib/xr/vrmic.js')).TRY_MS);
  await pg.waitForFunction(() => !!globalThis.__vrmic?.lastTry, null, { timeout: TRY_MS + 120000, polling: 250 }).catch(() => {});
  { const p = await P(); const m = await mic();
    const settledAfter = await ev(() => globalThis.__tryMs);
    check('in VR: exactly one acquisition attempted, and it is the one left hanging', p.gum - gumBefore === 1 && p.held === 1, JSON.stringify({ gum: p.gum - gumBefore, held: p.held }));
    // the try's length is not checked: with a 1 s race (12-06's mutant) the whole press still took >= 6 s here, the
    // retraction after it dominating; vrmic-exec holds TRY_MS on a fake clock. Printed for the eye
    console.log(`  · in VR: the try settled ${Math.round(settledAfter ?? -1)} ms after the press (TRY_MS ${TRY_MS})`);
    check('in VR: the hanging try ends by its timeout, with the verdict "later"', p.vrmic.lastTry?.how === 'timeout' && p.vrmic.lastTry?.verdict === 'later', JSON.stringify({ lastTry: p.vrmic.lastTry, settledAfter }));
    check('in VR: the intent is retracted (wantMic false, mic off)', m.wanted === false && m.micOn === false, JSON.stringify(m));
    // the page runs ~0.7 s/frame in a headless session, so the plate may have lived out its 7 s before this read:
    // 'shown' is "still up now, or was up for (most of) its full life", read in ONE evaluate with its timestamps
    const v = p.vrmic;
    const dbg = await ev(() => { const r = globalThis.__vrmic ?? {}; return { up: !!r.noteMesh?.parent, at: r.noteAt ?? 0, cleared: r.noteClearedAt ?? null, mat: r.noteMat ?? null }; });
    const life = dbg.cleared != null ? dbg.cleared - dbg.at : null;
    console.log(`  · note: up now=${dbg.up}, ${life == null ? 'not cleared yet' : `lived ${(life / 1000).toFixed(1)} s (its timer is 7 s)`}`);
    check('in VR: a head-locked note says permission is needed and when it will be asked', dbg.at > 0 && (dbg.up || life >= 6000) && /needs permission/.test(v.note) && /leave VR/.test(v.note), JSON.stringify({ ...dbg, note: v.note, life }));
    check('in VR: the plate wears the quads\' colour material (quadMaterial: an outputNode undoing ACES), depth still off',
      dbg.mat?.node && dbg.mat.output && dbg.mat.depthTest === false && dbg.mat.depthWrite === false, JSON.stringify(dbg.mat));
    check('in VR: the note rides the camera (head-locked), in front of the eyes', /Camera/.test(v.noteParent ?? '') && v.noteZ < 0, JSON.stringify({ parent: v.noteParent, z: v.noteZ }));
    check('in VR: the flag for the next flat-page moment is set', p.pending === '1', JSON.stringify(p.pending)); }
  saveUrl('vrmic-note-in-vr-texture', await ev(() => globalThis.__vrmic?.noteCanvas?.toDataURL('image/png')));
  // (no desktop shot here: headless, the mirror pauses itself for cost — xrmirror.js — so the desktop shows its banner, not the eyes)

  // ── exit: unaffected, then the flat page asks ──
  { const e = await endSession('after the in-VR fallback'); check('exit: the session ends and the page answers (the fallback does not hold it)', e.ok, `${e.s} s`); }
  { const shown = await ev(async () => (await import('./lib/xr/vrmic.js')).vrNoteShown()); check('exit: the note is gone', !shown); }
  await pg.waitForFunction(() => !!document.querySelector('#vrmic [data-act=later]'), null, { timeout: 15000, polling: 250 }).catch(() => {});
  { const c = await card(); check('after exit: the flat page asks ("Voice needs permission", Allow / Not now)', c?.title === 'Voice needs permission' && c.btns.join('|') === 'Allow microphone|Not now', JSON.stringify(c)); }
  await shot('vrmic-step-after-vr');
  await ev(() => document.querySelector('#vrmic [data-act=later]').click());
  { const p = await P(); check('after exit: "Not now" closes it, clears the flag, remembers the answer, enters nothing', !(await card()) && p.pending === null && p.choice === 'later' && p.grants === 1, JSON.stringify(p)); }

  // ── late: the hung request finally answers — the retraction must win ──
  await ev(() => { window.__probe.hang = false; window.__probe.held.splice(0).forEach((h) => h.release()); });
  // the late device arrives, and vrmic stops it: wait for its tracks to end (or the cap), then read the mic
  await tryUntil('the late stream arrived and its tracks ended', () => ev(() => { const s = window.__probe.streams.at(-1); return !!s && window.__probe.streams.length >= 2 && s.getTracks().every((t) => t.readyState === 'ended'); }), { ms: 10000 });
  { const m = await mic(); const { n, tracks } = await ev(() => { const s = window.__probe.streams.at(-1); return { n: window.__probe.streams.length, tracks: s ? s.getTracks().map((t) => t.readyState) : null }; });
    check('late: the device that arrived after the retraction is stopped, never published', n >= 2 && m.micOn === false && m.wanted === false && tracks?.every((s) => s === 'ended'), JSON.stringify({ m, n, tracks })); }

  check('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
} catch (e) { check('probe ran', false, `${e.stack || e.message}${errs.length ? ` — page errors: ${errs.slice(0, 3).join(' | ')}` : ''}`); }
finally {
  try { await browser.close(); } catch {}
  try { await world.close(); } catch {}
}
done();
