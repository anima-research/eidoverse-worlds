// xr-pointer-probe — the VR pointer pass (owner, 10-02, after comparing with Resonite): the "pointer visibility" setting,
// the ray's low-pass, stickiness on panel controls and nameplates, grip-alone panel grab (never on a control), and the
// surface dot. The real client presenting under IWER; the emulated CONTROLLERS are posed and their buttons pressed, and
// everything after that is the product's own frame (xr.js's per-hand loop). A fake peer joins as a plain socket for
// the nameplate checks (the xr-plate-card probe's peer).
//
//   bun test/client/xr-pointer-probe.mjs      (one Chrome at a time)
//
// xrpointer-test.mjs is the policy half (the numbers); this is the wiring, in a browser, through real buttons.
// THE GATE RUNS THE SMOKE PASS: Settings › VR's pointer and dot rows in the quad (a real laser and trigger pick "never"),
// the contextual mode on nothing, a panel, grip and trigger, never's click with no beam (idle, grip, trigger), the grip
// grab, and rows C: the laser's hover card on the peer's plate (xr-plate-card's smoke, folded here to share this boot).
// The rest ('always', never's no-beam matrix on nothing and on a panel (xrpointer-test holds the policy), the surface
// dot, smoothing, stickiness, nameplates, one hand alone, a hand dropped while carrying, the setting across a reload) runs only in
// test/labs/xr-pointer.lab.mjs (this file with LAB_FULL=1); the card's: test/labs/xr-plate-card.lab.mjs.
// Waits are frames counted to what a row needs (a pose or button lands on the next frame, its effect by the one after),
// or H.until a condition (a held control, a click, the list open). A frame wait REJECTS when the frames stop (none for
// 20 s; the harness's drawn() fails a stopped loop too): no row is read off frames that never ran. The section lines
// print the clock.
// Mutations, each seen red (12-06, 12-07): in xrpointer.js pointerVisible, ignore 'never' (never's click row); contextual
// ignores the grip (the contextual row); in xr.js's hand loop, grip or trigger shows the beam in any mode (never's click
// row, its grip and trigger reads); in vrpanel.js, rename the pointer visibility select (the settings row), the dot row
// never appended (the dot row); in
// dropdown.js, no in-quad host, an option that never sets the value (the settings row: was xr-session's D2, D4); the
// app's frame count frozen, as on a stalled host (the frame waits reject: the probe-ran row); a grip over a control
// grabs the panel, with BOTH guards gone (xr.js tryGrab and domquad.js domQuadsGrab; either alone still holds: the grab
// rows a, b (b: the full matrix only)); in xr.js, grab on a held grip (no !gripWas: c), never grab (xrPanelsGrab → null: d), no release on letting
// go (f), a trigger press while holding with both guards gone (the press's !holding and the release's cancel: e); rows C:
// xr.js never picks a plate (C1, all after), the laser's target ignores the plate (C2); in platecard.js, skip
// prepareQuadMaterial (C3), no pill half-width in the offset (C4), no lookAt (C5), scale × 1.2 (C6), 'mic muted' (C8),
// a hover kept when the laser leaves, which takes BOTH aimPlate keeping its aim on null and updatePlatesXR no longer
// clearing xrAim each frame (platecard.js :95; either alone still closes it: C10); in index.html, #platecard[data-xr] opacity .3 (C7), the mention
// button shown in VR (C9).
import { launchBrowser, ownedWorld, checker, iwerInit, noWebGL2, visorShown, enterVR } from '../harness/probe-harness.mjs';
import { pause } from '../gate/wait.ts';
import { helloOf } from '../../shared/protocol/hello.js';

const { check, na, done } = checker();
const FULL = process.env.LAB_FULL === '1';   // test/labs/xr-pointer.lab.mjs: every row; the gate: the smoke pass
const WORLD = 'pointer';

const world = await ownedWorld({ worlds: [WORLD], env: { SKIP_OPT_SWEEP: '1' } });
let browser = null;
const peers = [];
const errs = [], conErrs = [];
// One cap for every evaluate: a backstop for a page that stops answering, since the frame waits inside reject on their
// own (H.frames, H.until). 120 s: at load ~102 (a 16-shard gate beside other Chromes) an evaluate before the first row
// outran 60 s (12-06). By the cold read's clock the long one there is the helper install, its five imports one after
// another (14 s and 29 frames at load 14), not calibration; they load together now.
const ev = (pg, fn, arg, ms = 120000) => Promise.race([pg.evaluate(fn, arg),
  new Promise((_, rej) => setTimeout(() => rej(new Error(`evaluate timed out after ${ms} ms`)), ms))]);
function peer(id, pose) {
  const ws = new WebSocket(`${world.origin.replace(/^http/, 'ws')}/ws`);
  const p = { ws, pose, timer: null };
  ws.onopen = () => {
    ws.send(JSON.stringify({ type: 'join', hello: helloOf(), world: WORLD, id, token: world.key, replica: true }));
    p.timer = setInterval(() => { if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'pose', pose: p.pose })); }, 66);
  };
  peers.push(p);
  return p;
}
const J = (x) => JSON.stringify(x);
const T0 = Date.now(), at = () => `${((Date.now() - T0) / 1000).toFixed(1)} s`;   // each section's log line carries the clock

try {
  const L = await launchBrowser(); browser = L.browser;
  const noGL = await noWebGL2(L.page);
  if (noGL && process.platform === 'win32') {   // windows-latest's gap, as in xr-confirm: every row is n/a, with the reason
    na('xr-pointer (every row: an ?xr=1 boot)', `${noGL}: an ?xr=1 boot forces WebGL 2, so nothing here can run`);
    console.log(`OPTIONAL xr-pointer: n/a: ${noGL}`);   // run.ts lists it under "optional, not run"
    await browser.close(); await world.close(); done(` (${noGL})`);
  }
  // Linux and macOS have the context: losing it there is a FAIL, so the gate can't pass this suite with zero rows
  check('H0 precondition: this host gives a page the WebGL 2 context an ?xr=1 boot forces', !noGL, noGL);
  if (noGL) throw new Error(noGL);
  const pg = await L.page();
  await pg.addInitScript(() => { if (window.__probeInit) return; window.__probeInit = true; try { localStorage.setItem('ew-cloud-quality', 'off'); } catch {} });   // THE SKY GUARD
  await iwerInit(pg);
  pg.on('pageerror', (e) => errs.push(String(e)));
  pg.on('console', (m) => { if (m.type() === 'error') conErrs.push(m.text().slice(0, 200)); });
  pg.on('dialog', (d) => d.dismiss().catch(() => {}));

  const url = `${world.origin}/?world=${WORLD}&name=vrpointer&key=${world.key}&xr=1`;
  await pg.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await visorShown(pg, { timeout: 120000, me: true });
  const P = peer('vrpeer', { yaw: 0, speed: 0, clip: 'idle', presence: 'present', p: [0, 0, 6], mic: false, hear: false });
  await enterVR(pg);

  // ---- in-page helpers ----------------------------------------------------------------------------------------------
  await ev(pg, async () => {
    const [xr, pc, dq, xp, prefs] = await Promise.all(['./lib/xr/xr.js', './lib/avatar/platecard.js', './lib/xr/domquad.js', './lib/xr/xrpointer.js', './lib/xr/xr-prefs.js'].map((m) => import(m)));
    const T = EW.THREE, dev = window.__iwerDevice;
    const H = globalThis.__h = { xr, prefs, pc, dq, xp, T, R: {}, clicks: 0 };
    // every frame wait: polled on the app's frame number until `step(frames so far)` says done (anything but undefined);
    // REJECTS once no frame has come for 20 s (a stopped loop is a red, as in the harness's drawn(), whose clock is a total). Until 12-07 it resolved at a 20 s clock instead, and with no frames at all
    // 25 of the 27 rows still passed
    H.waitFrames = (what, step) => new Promise((res, rej) => { const f0 = globalThis.__perf.frameNo; let last = f0, t = performance.now();
      const iv = setInterval(() => { try { const f = globalThis.__perf.frameNo, r = step(f - f0);
        if (r !== undefined) { clearInterval(iv); res(r); } else if (f !== last) { last = f; t = performance.now(); }
        else if (performance.now() - t > 20000) { clearInterval(iv); rej(new Error(`${what}: ${f - f0} frames, then none for 20 s`)); }
      } catch (e) { clearInterval(iv); rej(e); } }, 15); });   // a throwing predicate fails with its own error, not the evaluate's cap
    H.frames = (n) => H.waitFrames(`H.frames(${n})`, (k) => (k >= n ? k : undefined));
    H.head = () => { const m = EW.renderer.xr.getCamera().matrixWorld; const p = new T.Vector3().setFromMatrixPosition(m);
      const f = new T.Vector3(-m.elements[8], 0, -m.elements[10]).normalize(); return { p, f, r: new T.Vector3(-f.z, 0, f.x) }; };
    H.ctl = (side) => dev.controllers[side];
    H.poseMat = (side) => { const c = H.ctl(side); return new T.Matrix4().compose(new T.Vector3(c.position.x, c.position.y, c.position.z),
      new T.Quaternion(c.quaternion.x, c.quaternion.y, c.quaternion.z, c.quaternion.w), new T.Vector3(1, 1, 1)); };
    // the RAW ray (three's controller object), not the smoothed aim: calibration maps the device pose to it
    H.calibrate = async (side) => { await H.frames(2); const W = xr.xrHands()[side].ray.matrixWorld.clone(); H.R[side] = W.multiply(H.poseMat(side).invert()); };
    H.aim = (side, from, to) => {
      const dir = new T.Vector3().subVectors(to, from).normalize();
      const Wd = new T.Matrix4().compose(from, new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 0, -1), dir), new T.Vector3(1, 1, 1));
      const Pm = H.R[side].clone().invert().multiply(Wd);
      const p = new T.Vector3(), q = new T.Quaternion(), s = new T.Vector3(); Pm.decompose(p, q, s);
      const c = H.ctl(side); c.position.set(p.x, p.y, p.z); c.quaternion.set(q.x, q.y, q.z, q.w);
    };
    H.handFrom = (side) => { const h = H.head(); return h.p.clone().addScaledVector(h.r, side === 'right' ? 0.15 : -0.15).addScaledVector(h.f, 0.15).add(new T.Vector3(0, -0.3, 0)); };
    H.down = (side) => { const from = H.handFrom(side); H.aim(side, from, from.clone().add(new T.Vector3(0, -1, 0.05))); };
    H.up = (side) => { const from = H.handFrom(side); H.aim(side, from, from.clone().add(new T.Vector3(0.02, 1, 0))); };   // the open sky: nothing to point at
    H.btn = (side, name, v) => H.ctl(side).updateButtonValue(name, v);   // 'trigger' | 'squeeze'
    H.dbg = (side = 'right') => xr.xrPointerDebug()[side];
    // a quad's world point at CSS px (px, py) from its frame's top-left
    H.meshOf = (id) => dq.domQuadMesh(id);
    H.worldAt = (id, px, py) => { const mesh = H.meshOf(id), fr = dq.domQuadTexture(id).dom.getBoundingClientRect();
      const { width: W, height: Hh } = mesh.geometry.parameters; mesh.updateMatrixWorld(true);
      return mesh.localToWorld(new T.Vector3((px / fr.width - 0.5) * W, (0.5 - py / fr.height) * Hh, 0)); };
    H.mPerPx = (id) => { const mesh = H.meshOf(id), fr = dq.domQuadTexture(id).dom.getBoundingClientRect(); const s = mesh.getWorldScale(new T.Vector3()); return mesh.geometry.parameters.width * s.x / fr.width; };
    H.rectIn = (id, el) => { const fr = dq.domQuadTexture(id).dom.getBoundingClientRect(), r = el.getBoundingClientRect(); return { l: r.left - fr.left, t: r.top - fr.top, r: r.right - fr.left, b: r.bottom - fr.top, cx: (r.left + r.right) / 2 - fr.left, cy: (r.top + r.bottom) / 2 - fr.top }; };
    H.ctlAt = (id, px, py) => { const fr = dq.domQuadTexture(id).dom.getBoundingClientRect(); return dq.controlAt(dq.domQuadTexture(id), px / fr.width, py / fr.height); };
    H.aimAt = (side, id, px, py) => H.aim(side, H.handFrom(side), H.worldAt(id, px, py));
    H.state = () => pc.plateCardState();
    // the control under the hand's DOT (which sits where the actual pick ray lands): what a trigger would press
    H.ctlUnderDot = (id, side = 'right') => { const d = xr.xrPointerDebug()[side].dot; if (!d.visible) return null; const mesh = H.meshOf(id), p = mesh.worldToLocal(new T.Vector3().fromArray(d.pos));
      const { width: W, height: Hh } = mesh.geometry.parameters; return dq.controlAt(dq.domQuadTexture(id), p.x / W + 0.5, 0.5 - p.y / Hh); };
    H.held = () => xr.xrDebug().held;
    // clicks on the settings frame, by target
    H.clickLog = [];
    H.watch = (dom) => { if (dom.__probeWatch) return; dom.__probeWatch = true; dom.addEventListener('click', (e) => H.clickLog.push(e.target), true); };
    H.clicksOn = (el) => H.clickLog.filter((t) => el === t || el.contains(t)).length;
    // a frame-counted wait that ends once `pred` holds (read from the `min`th frame: a pose or button lands on the next one);
    // false only once `max` frames have really run
    H.until = (pred, max = 12, min = 1) => H.waitFrames(`H.until(max ${max})`, (k) => (k >= min && pred() ? true : k >= max ? false : undefined));
    // a trigger pull: pressed for 2 frames, then released until `done` (a click landed) or 2 frames
    H.pull = async (side, done = null) => { H.btn(side, 'trigger', 1); await H.frames(2); H.btn(side, 'trigger', 0); await (done ? H.until(done, 8) : H.frames(2)); };
  });
  await pg.waitForFunction(() => globalThis.__perf.frameNo > 0, null, { timeout: 30000 });
  console.log(`  · ${at()} presenting`);
  await ev(pg, async () => { await __h.calibrate('right'); await __h.calibrate('left'); __h.down('right'); __h.down('left'); await __h.frames(2); });
  // the hover card's peer (rows C), 3 m in front of the headset on my floor. Its avatar load pins the main thread (a VRM on
  // software GL): waited out here, on one generous clock, so no row's frame wait runs through it (the gate's 12-06 red)
  P.pose = { ...P.pose, p: await ev(pg, () => { const h = __h.head(), me = EW.myState.pos; const p = h.p.clone().addScaledVector(h.f, 3); return [p.x, me.y, p.z]; }) };
  await pg.waitForFunction(() => { const r = EW.remotes.get('vrpeer'); return r?.avatar?.label?.visible && r.hear === false && !r.loading; }, null, { timeout: 150000, polling: 250 });
  console.log(`  · ${at()} the peer's avatar is in`);
  // buttons are trusted 700 ms after the input sources appear (xr.js inputsSettledAt): wait it out, 1.2 s on the clock
  await pause('buttons are trusted 700 ms after the input sources appear (xr.js inputsSettledAt)', 1200);

  // ---- the settings quad, alone, with its VR tab chosen by a real trigger ----------------------------------------------
  const st0 = await ev(pg, async () => {
    const dq = __h.dq;
    for (const q of dq.domQuadIds()) dq.domQuadShow(q, q === 'settings');   // shown synchronously (domquad.js setVisible)
    const dom = dq.domQuadTexture('settings')?.dom; if (!dom) return { noSettings: dq.domQuadIds() };
    __h.watch(dom);
    const tab = document.getElementById('sec-vr-tab'); tab.scrollIntoView({ block: 'nearest', inline: 'center' });
    const r = __h.rectIn('settings', tab);
    __h.aimAt('right', 'settings', r.cx, r.cy); await __h.until(() => tab.contains(__h.dbg().heldEl), 12);
    const heldBefore = __h.dbg().held;
    await __h.pull('right', () => __h.clicksOn(tab) > 0);
    return { heldBefore, clicked: __h.clicksOn(tab), open: document.getElementById('sec-vr')?.classList.contains('open'), visible: dq.domQuadOpen('settings') };
  });
  console.log(`  · ${at()} settings`, J(st0));
  if (!st0.visible || !st0.open) throw new Error(`readiness gate: the settings quad's VR tab did not open: ${J(st0)}`);
  check('stage: a real trigger on the settings quad\'s VR tab chose it (the laser held the tab first)', st0.clicked === 1 && st0.heldBefore?.kind === 'panel', J(st0));

  // ---- 1. the setting's row, in the VR quad --------------------------------------------------------------------------
  const row = await ev(pg, async () => {
    const sel = document.getElementById('vr-pointer-visibility'), btn = sel?.nextElementSibling;
    if (!sel || !btn?.classList.contains('dd')) return { sel: !!sel, btn: btn?.className };
    const tex = __h.dq.domQuadTexture('settings');
    btn.scrollIntoView({ block: 'center' }); tex.update();   // a script's scroll is no DOM mutation, so nothing re-rasters it: the probe does (htmlmesh.js update)
    const r = __h.rectIn('settings', btn), fr = tex.dom.getBoundingClientRect();
    const at = tex.elementAt(r.cx / fr.width, r.cy / fr.height);
    // ink: the raster under the button is not one flat colour (the label and caret are drawn)
    const cv = tex.image, sx = cv.width / fr.width, sy = cv.height / fr.height;
    const px = cv.getContext('2d').getImageData(Math.round(r.l * sx), Math.round(r.t * sy), Math.max(1, Math.round((r.r - r.l) * sx)), Math.max(1, Math.round((r.b - r.t) * sy))).data;
    let lo = 255, hi = 0; for (let i = 0; i < px.length; i += 4) { const l = (px[i] + px[i + 1] + px[i + 2]) / 3; lo = Math.min(lo, l); hi = Math.max(hi, l); }
    const atIsBtn = !!at && (at === btn || btn.contains(at)), atTag = at && `${at.tagName.toLowerCase()}.${String(at.className).split(' ')[0]}`;   // now: the label repaints (a new span) once the choice lands
    const label = btn.textContent.trim(), nativeHidden = getComputedStyle(sel).opacity === '0' || getComputedStyle(sel).display === 'none';
    const rowLabel = sel.closest('.row')?.querySelector('.nm')?.textContent;
    // choose 'never' the way a person does: trigger on the button, then on the option in the list (inside the quad)
    __h.aimAt('right', 'settings', r.cx, r.cy); await __h.until(() => __h.dbg().heldEl === btn || btn.contains(__h.dbg().heldEl), 12); await __h.pull('right', () => tex.dom.querySelector('.dd-pop'));
    const pop = tex.dom.querySelector('.dd-pop'), opt = pop && [...pop.querySelectorAll('.dd-opt')].find((o) => /^never/.test(o.textContent));
    let chose = null;
    if (opt) { const o = __h.rectIn('settings', opt); __h.aimAt('right', 'settings', o.cx, o.cy); await __h.until(() => __h.dbg().heldEl === opt || opt.contains(__h.dbg().heldEl), 12);
      await __h.pull('right', () => __h.prefs.xrPrefs.pointerVisibility === 'never'); chose = __h.prefs.xrPrefs.pointerVisibility; }
    let stored = null; try { stored = JSON.parse(localStorage.getItem('ew-xr-prefs') || '{}').pointerVisibility; } catch {}
    return { rowLabel, label, opts: [...sel.options].map((o) => o.value), atIsBtn, at: atTag, nativeHidden, ink: hi - lo, popInQuad: !!pop, chose, stored, after: btn.textContent.trim() };
  });
  console.log(`  · ${at()} row`, J(row));
  check('Settings › VR\'s "pointer visibility" row (always / never / contextual, contextual by default) is in the VR quad: the house dropdown is what the laser finds there, drawn with ink, the native select hidden; a laser + trigger opens its list inside the quad and picks "never", and the pref and its storage follow',
    row.rowLabel === 'pointer visibility' && J(row.opts) === J(['always', 'never', 'contextual']) && /^contextual/.test(row.label)
    && row.atIsBtn && row.ink > 60 && row.nativeHidden
    && row.popInQuad && row.chose === 'never' && row.stored === 'never' && /^never/.test(row.after), J(row));

  const drow = await ev(pg, async () => {
    const sel = document.getElementById('vr-dot-visibility'), btn = sel?.nextElementSibling, pv = document.getElementById('vr-pointer-visibility');
    if (!sel) return { none: true };
    const tex = __h.dq.domQuadTexture('settings'), fr = tex.dom.getBoundingClientRect(); btn.scrollIntoView({ block: 'center' });   // elementAt reads the DOM: no frame needed
    const r = __h.rectIn('settings', btn), at = tex.elementAt(r.cx / fr.width, r.cy / fr.height);
    return { label: sel.closest('.row')?.querySelector('.nm')?.textContent, opts: [...sel.options].map((o) => o.value), value: sel.value, inQuad: !!at && (at === btn || btn.contains(at)),
      nextToPointer: pv?.closest('.row')?.nextElementSibling === sel.closest('.row'), pref: __h.prefs.xrPrefs.dotVisibility };
  });
  console.log(`  · ${at()} dot row`, J(drow));
  check('Settings › VR has a "surface dot visibility" row right after pointer visibility: always / never / contextual, contextual by default, in the VR quad',
    drow.label === 'surface dot visibility' && J(drow.opts) === J(['always', 'never', 'contextual']) && drow.value === 'contextual' && drow.pref === 'contextual' && drow.inQuad && drow.nextToPointer, J(drow));

  // ---- spots on the settings quad: a background point (no control) and a control with room around it ----------------
  const spots = await ev(pg, async () => {
    const H = __h, dom = H.dq.domQuadTexture('settings').dom, fr = dom.getBoundingClientRect();
    const sec = document.getElementById('sec-vr'); sec.querySelector('.body')?.scrollIntoView?.({ block: 'start' });   // ctlAt reads the DOM
    const from = H.handFrom('right'), mpp = H.mPerPx('settings');
    const pxFor = (x, y, rad) => from.distanceTo(H.worldAt('settings', x, y)) * Math.tan(rad) / mpp;
    const STAY = H.xp.STICK_STAY_RAD;
    // background: a non-control point with NO control within twice the stay margin (else the laser, coming off a
    // control nearby, would rightly still hold it): the title strip first, then a grid
    const clear = (x, y) => { const k = pxFor(x, y, 2 * STAY); if (x < k || y < k || x > fr.width - k || y > fr.height - k) return false;
      for (let a = 0; a < 16; a++) for (const f of [0, 0.5, 1]) if (H.ctlAt('settings', x + Math.cos(a * Math.PI / 8) * k * f, y + Math.sin(a * Math.PI / 8) * k * f)) return false; return true; };
    let bg = null; const head = dom.querySelector('.fr-head');
    if (head) { const r = H.rectIn('settings', head); for (let x = r.l + 10; x < r.r - 10 && !bg; x += 4) if (clear(x, r.cy)) bg = { x, y: r.cy, where: 'title' }; }
    for (let y = 20; y < fr.height - 10 && !bg; y += 6) for (let x = 10; x < fr.width - 10 && !bg; x += 6) if (clear(x, y)) bg = { x, y, where: 'grid' };
    // stickiness: a visible control, a direction from its edge where the laser leaves it onto BACKGROUND that stays
    // background well past the stay margin. Distances are angles at the hand (px ← metres ← angle × distance).
    const ctls = [...dom.querySelectorAll('button, .dd, input, label')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 8 && r.height > 8 && r.top >= fr.top + 2 && r.bottom <= fr.bottom - 2 && r.left >= fr.left && r.right <= fr.right; });
    let stick = null;
    for (const el of ctls) {
      const r = H.rectIn('settings', el), c = H.ctlAt('settings', r.cx, r.cy); if (!c || !(c === el || el.contains(c) || c.contains(el))) continue;
      for (const [dx, dy] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
        const ex = dx ? (dx > 0 ? r.r : r.l) : r.cx, ey = dy ? (dy > 0 ? r.b : r.t) : r.cy;
        const inside = { x: ex - dx * 2, y: ey - dy * 2 };
        const k = pxFor(ex, ey, STAY);
        const near = { x: ex + dx * 0.5 * k, y: ey + dy * 0.5 * k }, far = { x: ex + dx * 1.7 * k, y: ey + dy * 1.7 * k };
        const ok = (p) => p.x > 4 && p.y > 4 && p.x < fr.width - 4 && p.y < fr.height - 4;
        if (!ok(near) || !ok(far)) continue;
        // every sample on the way out is background (so this is the stay case, not the yield case)
        let clear = true; for (let f = 0.15; f <= 1.75; f += 0.1) if (H.ctlAt('settings', ex + dx * f * k, ey + dy * f * k)) { clear = false; break; }
        if (!clear) continue;
        stick = { tag: el.tagName.toLowerCase() + (el.className ? '.' + String(el.className).split(' ')[0] : ''), text: el.textContent.trim().slice(0, 20), inside, near, far, kPx: +k.toFixed(1), dir: [dx, dy] };
        H.stickEl = el; break;
      }
      if (stick) break;
    }
    // yield: two neighbouring tabs in the strip; the seam point just inside B, within the yield margin of A's last point
    let yieldT = null; const tabs = [...dom.querySelectorAll('.pf-tab')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 8 && r.left >= fr.left && r.right <= fr.right; });
    for (let i = 0; i + 1 < tabs.length && !yieldT; i++) {
      const a = H.rectIn('settings', tabs[i]), b = H.rectIn('settings', tabs[i + 1]); if (Math.abs(a.cy - b.cy) > 2) continue;
      const y = a.cy; let ain = null, bin = null;
      for (let x = a.r - 0.5; x > a.l; x -= 0.5) if (H.ctlAt('settings', x, y) === tabs[i]) { ain = x; break; }
      for (let x = a.r; x < b.r; x += 0.5) if (H.ctlAt('settings', x, y) === tabs[i + 1]) { bin = x + 0.5; break; }
      if (ain == null || bin == null) continue;
      const ang = H.xp.angleTo(from, H.worldAt('settings', ain, y).sub(from).normalize(), H.worldAt('settings', bin, y));
      yieldT = { a: { x: ain, y }, b: { x: bin, y }, bc: { x: b.cx, y }, seamRad: +ang.toFixed(4), A: tabs[i].id, B: tabs[i + 1].id };
      H.yieldEls = [tabs[i], tabs[i + 1]];
    }
    return { bg, stick, yieldT, nCtl: ctls.length };
  });
  console.log(`  · ${at()} spots`, J(spots));
  if (!spots.bg) throw new Error(`no background spot on the settings quad: ${J(spots)}`);

  // ---- 2. the laser modes -------------------------------------------------------------------------------------------
  const modes = await ev(pg, async ({ bg, full }) => {
    const H = __h, out = {};
    for (const m of full ? ['contextual', 'always', 'never'] : ['contextual']) {   // the smoke pass: the default (never: its click row below, and xrpointer-test's)
      H.prefs.setXrPref('pointerVisibility', m);
      const row = {};
      // each state is read 2 frames after it is set (the frame that reads it, the one after); grip hands over to trigger in one step
      H.up('right'); await H.frames(2); row.nothing = H.dbg().laser.visible; row.nothingLen = H.dbg().laser.len; row.nothingOp = H.dbg().laser.opacity;
      H.aimAt('right', 'settings', bg.x, bg.y); await H.frames(2); row.panel = H.dbg().laser.visible; row.panelLen = H.dbg().laser.len;
      row.panelWant = +H.xr.xrHands().right.aim.getWorldPosition(new H.T.Vector3()).distanceTo(H.worldAt('settings', bg.x, bg.y)).toFixed(4);
      H.up('right'); H.btn('right', 'squeeze', 1); await H.frames(2); row.grip = H.dbg().laser.visible;
      H.btn('right', 'squeeze', 0); H.btn('right', 'trigger', 1); await H.frames(2); row.trig = H.dbg().laser.visible; H.btn('right', 'trigger', 0);
      out[m] = row;
    }
    return out;
  }, { bg: spots.bg, full: FULL });
  console.log(`  · ${at()} modes`, J(modes));
  const vis = (r) => [r.nothing, r.panel, r.grip, r.trig].map((v) => +v).join('');
  check('contextual: no beam on nothing; a beam on a panel, with grip held (the faint search beam), with trigger held', vis(modes.contextual) === '0111', vis(modes.contextual));
  if (FULL) {
    check('always: the beam on nothing too — short (1.8 m) and faint', vis(modes.always) === '1111' && Math.abs(modes.always.nothingLen - 1.8) < 0.01 && modes.always.nothingOp <= 0.45, J(modes.always));
    check('…and drawn out to the hit on a panel', Math.abs(modes.always.panelLen - modes.always.panelWant) < 0.02, J(modes.always));
    check('never: no beam anywhere, buttons or not', vis(modes.never) === '0000', vis(modes.never));
  }

  // never: pointing still works — a trigger on a control clicks it and the laser holds it (stick scrolling isn't run here)
  const never = await ev(pg, async () => {
    const H = __h; H.prefs.setXrPref('pointerVisibility', 'never');
    const tab = H.yieldEls?.[0] ?? document.getElementById('sec-vr-tab'); const r = H.rectIn('settings', tab);
    const c0 = H.clicksOn(tab);
    H.aimAt('right', 'settings', r.cx, r.cy); await H.until(() => tab.contains(H.dbg().heldEl), 12);
    const held = H.dbg().held, visible = H.dbg().laser.visible;
    // the beam with grip held, then (grip handing over to trigger in one step) with the trigger held: the click's pull
    H.btn('right', 'squeeze', 1); await H.frames(2); const grip = H.dbg().laser.visible;
    H.btn('right', 'squeeze', 0); H.btn('right', 'trigger', 1); await H.frames(2); const trig = H.dbg().laser.visible;
    H.btn('right', 'trigger', 0); await H.until(() => H.clicksOn(tab) > c0, 8);
    return { clicked: H.clicksOn(tab) - c0, held, visible, grip, trig, tab: tab.id };
  });
  check('never: a trigger on a control still clicks it, and the laser still holds it — with no beam drawn, idle, with grip or with trigger held',
    never.clicked === 1 && never.held?.kind === 'panel' && !never.visible && !never.grip && !never.trig, J(never));

  if (FULL) {   // the full matrix only (test/labs/xr-pointer.lab.mjs)
  // ---- the surface dot -------------------------------------------------------------------------------------------------
  const dot = await ev(pg, async ({ bg }) => {
    const H = __h, T = H.T, out = {};
    const eyeP = () => EW.renderer.xr.getCamera().getWorldPosition(new T.Vector3());
    const read = () => { const d = H.dbg().dot; return { ...d, p: new T.Vector3().fromArray(d.pos), n: new T.Vector3().fromArray(d.normal) }; };
    for (const m of ['contextual', 'never']) {
      H.prefs.setXrPref('pointerVisibility', m);
      H.aimAt('right', 'settings', bg.x, bg.y); await H.frames(8);
      const d = read(), want = H.worldAt('settings', bg.x, bg.y), mesh = H.meshOf('settings');
      const qn = new T.Vector3(0, 0, 1).applyQuaternion(mesh.getWorldQuaternion(new T.Quaternion())), e = eyeP();
      const off = d.p.clone().sub(want);
      out[m] = { visible: d.visible, beam: H.dbg().laser.visible, inScene: d.inScene, bent: H.dbg().bent,
        along: +off.dot(qn).toFixed(4), across: +off.clone().addScaledVector(qn, -off.dot(qn)).length().toFixed(4),   // lift off the surface; slide along it
        facing: +d.n.dot(qn).toFixed(4), angDiam: +(d.diam / e.distanceTo(d.p)).toFixed(5) };
    }
    H.prefs.setXrPref('pointerVisibility', 'contextual');
    H.up('right'); await H.frames(6); out.none = read().visible;
    // world entities: a box registered in the world's entity table for the check (then removed) — PLAIN first (no
    // components: a wall), then INTERACTABLE (a reactions component, as a button has)
    const world = await import('./lib/world.js'); const { replica } = await import('./lib/net.js');
    const from = H.handFrom('right'), h = H.head(), at = from.clone().addScaledVector(h.f, 2.2).add(new T.Vector3(0, 0.2, 0));
    const box = new T.Mesh(new T.BoxGeometry(0.6, 0.6, 0.6), new T.MeshBasicNodeMaterial({ color: 0x556677 }));
    box.position.copy(at); box.lookAt(from.x, at.y, from.z); box.userData.entityId = 'probe-box'; EW.scene.add(box); box.updateMatrixWorld(true);
    world.entities.set('probe-box', box);
    const want = +from.distanceTo(at.clone().addScaledVector(from.clone().sub(at).normalize(), 0.3)).toFixed(2);
    const beam = () => ({ vis: H.dbg().laser.visible, len: +H.dbg().laser.len.toFixed(2), op: H.dbg().laser.opacity });
    try {
      H.aim('right', from, at); await H.frames(5);
      out.plainIdle = { dot: read().visible, beam: beam(), ent: H.dbg().ent };
      H.btn('right', 'squeeze', 1); await H.frames(5);
      out.plainGrip = { dot: read().visible, beam: beam() };
      H.btn('right', 'squeeze', 0); await H.frames(3);
      H.prefs.setXrPref('dotVisibility', 'always'); await H.frames(4);
      out.plainAlways = { dot: read().visible, kind: H.dbg().dot.kind };
      H.prefs.setXrPref('dotVisibility', 'contextual');
      // the record every reader holds is the fold's (world.js bagOf reads replica.st, C7c): the probe's fake entity gets a fake record there
      // an INTERACTABLE record: a reactions component (xrpointer.js interactable). Until 12-06 this was a `sockets` map on
      // the host, which the fold no longer has (a socket is a child entity with a `socket` component, world.js socketsOn)
      replica.st.entities['probe-box'] = { born: 0, c: { transform: {}, reactions: { click: [{ say: 'probe' }] } } }; await H.frames(5);
      const d = read(), fn = from.clone().sub(at).setY(0).normalize();   // the face toward the hand: its plane is 0.3 m out along fn
      const toRay = d.p.clone().sub(from).cross(at.clone().sub(from).normalize()).length();
      out.ent = { visible: d.visible, kind: H.dbg().dot.kind, beam: beam(), want, ent: H.dbg().ent, lift: +(d.p.clone().sub(at).dot(fn) - 0.3).toFixed(4), onRay: +toRay.toFixed(4), facing: +d.n.dot(fn).toFixed(4), angDiam: +(d.diam / eyeP().distanceTo(d.p)).toFixed(5) };
      // pointer visibility 'never' hides only the beam: the dot keeps its own setting; dot 'never' hides the dot
      H.prefs.setXrPref('pointerVisibility', 'never'); await H.frames(3); out.entNeverBeam = { dot: read().visible, beam: H.dbg().laser.visible };
      H.prefs.setXrPref('pointerVisibility', 'contextual'); H.prefs.setXrPref('dotVisibility', 'never'); await H.frames(3); out.entNeverDot = { dot: read().visible, beam: H.dbg().laser.visible };
      H.prefs.setXrPref('dotVisibility', 'contextual');
    } finally { world.entities.delete('probe-box'); delete replica.st.entities['probe-box']; box.removeFromParent(); }
    return out;
  }, { bg: spots.bg });
  console.log(`  · ${at()} dot`, J(dot));
  const DOT = 0.007;
  check('the dot sits on the panel where the laser meets it (a hair off the surface, on the hit point), facing out', dot.contextual.visible && dot.contextual.inScene
    && dot.contextual.along > 0 && dot.contextual.along < 0.004 && dot.contextual.across < 0.003 && dot.contextual.facing > 0.999, J(dot.contextual));
  check('…constant in angle (≈0.007 rad across, at any distance)', Math.abs(dot.contextual.angDiam - DOT) < 0.0005 && Math.abs(dot.ent?.angDiam - DOT) < 0.0005, J([dot.contextual.angDiam, dot.ent?.angDiam]));
  check('…shown in never mode too, with no beam: it is the only mark', dot.never.visible && !dot.never.beam && dot.never.across < 0.003, J(dot.never));
  check('…hidden with no target', dot.none === false, J(dot.none));
  check('a PLAIN entity (a wall), contextual: an idle hand shows no beam and no dot', dot.plainIdle?.ent?.id === 'probe-box' && !dot.plainIdle.ent.interactable && !dot.plainIdle.dot && !dot.plainIdle.beam.vis, J(dot.plainIdle));
  check('…grip held: the search beam reaches it (full length), but no dot (contextual dot = the beam\'s targets only)', dot.plainGrip?.beam.vis && Math.abs(dot.plainGrip.beam.len - dot.ent?.want) < 0.05 && !dot.plainGrip.dot, J({ g: dot.plainGrip, want: dot.ent?.want }));
  check('…dot visibility "always": the dot marks it, as a plain dot (nothing to do there)', dot.plainAlways?.dot && dot.plainAlways.kind === 'dot', J(dot.plainAlways));
  check('an INTERACTABLE entity (reactions), idle hand: the contextual beam reaches it at full strength and the dot sits on its face as a click icon',
    dot.ent?.ent?.interactable && dot.ent.visible && dot.ent.kind === 'click' && dot.ent.beam.vis && Math.abs(dot.ent.beam.len - dot.ent.want) < 0.05 && dot.ent.beam.op >= 0.85
    && dot.ent.lift >= 0 && dot.ent.lift < 0.01 && dot.ent.onRay < 0.01 && dot.ent.facing > 0.99, J(dot.ent));
  check('pointer visibility "never" hides only the beam (the dot keeps its own setting); dot visibility "never" hides only the dot',
    dot.entNeverBeam?.dot && !dot.entNeverBeam.beam && !dot.entNeverDot?.dot && dot.entNeverDot.beam, J([dot.entNeverBeam, dot.entNeverDot]));

  // ---- 3. smoothing, as wired: the aim is the controller's ray low-passed by the frame's own dt ----------------------
  const sm = await ev(pg, async ({ bg }) => {
    const H = __h, T = H.T; H.prefs.setXrPref('pointerVisibility', 'always');
    H.aimAt('right', 'settings', bg.x, bg.y); await H.frames(10);
    const hand = H.xr.xrHands().right;
    const ang = () => hand.aim.getWorldQuaternion(new T.Quaternion()).angleTo(hand.ray.getWorldQuaternion(new T.Quaternion()));
    const settled = ang();
    // a 0.15 rad step (under the snap angle): sample the lag every frame for 6 frames with the frame's dt
    const from = H.handFrom('right'), to = H.worldAt('settings', bg.x, bg.y);
    const q = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), 0.15);
    H.aim('right', from, from.clone().add(to.clone().sub(from).applyQuaternion(q)));
    const rows = []; let f = globalThis.__perf.frameNo, t = performance.now(); const t0 = t;
    while (rows.length < 6 && performance.now() - t0 < 15000) { await new Promise((tick) => setTimeout(tick, 5));
      if (globalThis.__perf.frameNo !== f) { const now = performance.now(); const lq = hand.laser.getWorldQuaternion(new T.Quaternion());
        // the beam's angle to the aim and to the raw controller ray, on the same frame (they differ only while it lags)
        rows.push({ lag: +ang().toFixed(5), dtMs: +(now - t).toFixed(1), beamToAim: +lq.angleTo(hand.aim.getWorldQuaternion(new T.Quaternion())).toFixed(6), beamToRaw: +lq.angleTo(hand.ray.getWorldQuaternion(new T.Quaternion())).toFixed(6) });
        f = globalThis.__perf.frameNo; t = now; } }
    return { settled: +settled.toFixed(6), rows, tau: H.xp.POINTER_TAU };
  }, { bg: spots.bg });
  console.log(`  · ${at()} smoothing`, J(sm));
  // in headless software GL a frame is tens to hundreds of ms, so the lag closes in a frame or two; what must hold:
  // right after the step the aim trails the controller (it is filtered), and it closes to nothing (it is not stuck)
  const firstLag = sm.rows.find((r) => r.lag > 5e-5);   // frameloop.js caps dt at 0.1 s: two frames after the step at least 0.15·e^(−2·0.1/τ) ≈ 2e-4 rad is left
  check('smoothing is wired: after a 0.15 rad step the aim trails the controller, then closes on it', !!firstLag && sm.rows.at(-1).lag < 0.002 && sm.settled < 0.002, J(sm));
  check('…the beam is drawn along the smoothed aim, not the raw controller ray (on the frame it lags)', !!firstLag && firstLag.beamToAim < 1e-5 && firstLag.beamToRaw > 5e-5, J(firstLag));

  // ---- 4. stickiness on a panel control ---------------------------------------------------------------------------------
  if (!spots.stick) check('stickiness: found a control with background around it on the settings quad', false, J(spots));
  else {
    const stk = await ev(pg, async (s) => {
      const H = __h, el = H.stickEl, rows = {};
      const go = async (p, n = 8) => { H.aimAt('right', 'settings', p.x, p.y); await H.frames(n); const d = H.dbg(), u = H.ctlUnderDot('settings');
        return { held: d.held, el: d.heldEl === el || (d.heldEl && el.contains(d.heldEl)), bent: d.bent, len: d.laser.len, dotOn: !!u && (u === el || el.contains(u)) }; };
      rows.inside = await go(s.inside);
      rows.near = await go(s.near);
      rows.far = await go(s.far);
      // again, and this time a trigger at the drifted point (a press drops the hold: it is checked last)
      await go(s.inside); await go(s.near);
      const c0 = H.clicksOn(el); await H.pull('right'); rows.nearClick = H.clicksOn(el) - c0;
      // the raw ray at `near` is on background: confirm it, so 'held' above is the stickiness and not a miss
      rows.rawNear = H.ctlAt('settings', s.near.x, s.near.y)?.tagName ?? null;
      return rows;
    }, spots.stick);
    console.log(`  · ${at()} stick`, J(stk));
    check('stickiness: the laser on a control holds it', stk.inside.el && !stk.inside.bent, J(stk.inside));
    check('…drifting half the stay margin onto background, it still holds it: the ray bends onto it (the dot is on the control)', stk.rawNear === null && stk.near.el && stk.near.bent && stk.near.dotOn, J({ near: stk.near, raw: stk.rawNear }));
    check('…and a trigger there clicks that control', stk.nearClick === 1, J(stk));
    check('…past the margin (1.7×) it lets go', !stk.far.held && !stk.far.bent, J(stk.far));
  }
  if (!spots.yieldT) console.log(`  · ${at()} yield: no neighbouring tabs with a shared seam (not testable on this layout)`);
  else {
    const yl = await ev(pg, async (s) => {
      const H = __h, [A, B] = H.yieldEls;
      const go = async (p, n = 8) => { H.aimAt('right', 'settings', p.x, p.y); await H.frames(n); const d = H.dbg(), u = H.ctlUnderDot('settings'); return { A: d.heldEl === A, B: d.heldEl === B, bent: d.bent, dotA: u === A, dotB: u === B }; };
      return { a: await go(s.a), seam: await go(s.b), deep: await go(s.bc), rawSeamIsB: H.ctlAt('settings', s.b.x, s.b.y) === B };
    }, spots.yieldT);
    console.log(`  · ${at()} yield`, J(yl), 'seam', spots.yieldT.seamRad, 'rad');
    check('yield: across the seam onto the next tab, within the yield margin, the first tab still holds (no flicker)',
      spots.yieldT.seamRad < 0.008 && yl.a.A && yl.rawSeamIsB && yl.seam.A && yl.seam.bent && yl.seam.dotA, J(yl));
    check('…well into the next tab, it takes over', yl.deep.B && !yl.deep.bent && yl.deep.dotB, J(yl.deep));
  }

  }
  // ---- 5. grab: grip alone, never on a control; no chord ---------------------------------------------------------------
  const grab = await ev(pg, async ({ bg, full }) => {
    const H = __h, out = {}, ctl = H.stickEl ?? document.getElementById('sec-vr-tab'), r = H.rectIn('settings', ctl);
    H.prefs.setXrPref('pointerVisibility', 'contextual');
    // a) grip over a control: nothing (2 frames: the press read, then its effect)
    H.aimAt('right', 'settings', r.cx, r.cy); out.aimOnCtl = await H.until(() => H.dbg().heldEl === ctl || ctl.contains(H.dbg().heldEl), 12);   // the aim reached it (bot #453 9)
    H.btn('right', 'squeeze', 1); await H.frames(2); out.onCtl = H.held(); H.btn('right', 'squeeze', 0); await H.frames(2);
    // b) grip + trigger together over a control: the trigger clicks, nothing is grabbed (no chord). Full matrix only: a's mutant is its red
    if (full) { const c0 = H.clicksOn(ctl);
    H.btn('right', 'squeeze', 1); H.btn('right', 'trigger', 1); await H.frames(2); out.chordCtl = H.held();
    H.btn('right', 'trigger', 0); await H.until(() => H.clicksOn(ctl) > c0, 8); H.btn('right', 'squeeze', 0); await H.frames(2); out.chordCtlClicks = H.clicksOn(ctl) - c0; }
    // c) the old chord's shape: grip held FIRST over nothing, the laser swept onto the background, then the trigger
    H.up('right'); await H.frames(2); H.btn('right', 'squeeze', 1); await H.frames(2);
    H.aimAt('right', 'settings', bg.x, bg.y); await H.frames(2); H.btn('right', 'trigger', 1); await H.frames(2); out.sweptChord = H.held();
    H.btn('right', 'trigger', 0); H.btn('right', 'squeeze', 0); await H.frames(2);
    // d) grip alone on the background (or title): it grabs; the panel rides the hand
    const mesh = H.meshOf('settings');
    H.btn('right', 'squeeze', 1); await H.until(() => H.held(), 8); out.onBg = H.held(); out.inGrip = mesh.parent === H.xr.xrHands().right.grip;
    // e) the trigger while holding: nothing happens (no click anywhere, still held)
    const n0 = H.clickLog.length; H.btn('right', 'trigger', 1); await H.frames(2); H.btn('right', 'trigger', 0); await H.frames(2);
    out.trigWhileHeld = { clicks: H.clickLog.length - n0, held: H.held() };
    // f) grip released: placed, back on the rig
    H.btn('right', 'squeeze', 0); await H.until(() => H.held() === null, 8); out.released = H.held(); out.backOnRig = mesh.parent === H.xr.xrRig();
    return out;
  }, { bg: spots.bg, full: FULL });
  console.log(`  · ${at()} grab`, J(grab));
  check('grip over a control does NOT grab the panel (the aim on the control first)', grab.aimOnCtl === true && grab.onCtl === null, J(grab));
  if (FULL) check('grip + trigger over a control: the trigger clicks it, the panel is not grabbed (no chord)', grab.chordCtl === null && grab.chordCtlClicks === 1, J(grab));
  check('grip held first, laser swept onto the background, then trigger: not a grab (the old chord is gone; grip grabs on its press only)', grab.sweptChord === null, J(grab));
  check('grip alone on the panel\'s background grabs it: it rides the hand', grab.onBg === 'settings' && grab.inGrip, J(grab));
  check('…the trigger while holding does nothing (no click, still held)', grab.trigWhileHeld.clicks === 0 && grab.trigWhileHeld.held === 'settings', J(grab.trigWhileHeld));
  check('…released with the grip, back on the rig', grab.released === null && grab.backOnRig, J(grab));

  // ---- C. the hover card (xr-plate-card's smoke, folded here to share this boot; its full matrix: test/labs/xr-plate-card.lab.mjs) ----
  await ev(pg, () => { __h.dq.domQuadShow('settings', false); __h.prefs.setXrPref('pointerVisibility', 'contextual'); __h.down('right'); });
  await pg.waitForFunction(() => { const r = EW.remotes.get('vrpeer'), lab = r?.avatar?.label; return lab?.visible && r.hear === false && !r.loading && lab.userData.occluded !== true; }, null, { timeout: 90000, polling: 100 });
  // poll the card state until `want` (or the clock): the open card, or closed
  const watch = (want, ms = 8000) => ev(pg, async ([want, ms]) => {
    const f = new Function('s', `return (${want})(s)`); const t0 = performance.now();
    while (performance.now() - t0 < ms) { const s = __h.state(); if (f(s)) return { ok: true, s }; await new Promise((tick) => setTimeout(tick, 25)); }
    return { ok: false, s: __h.state() };
  }, [want.toString(), ms]);
  await ev(pg, () => { __h.aim('right', __h.handFrom('right'), EW.remotes.get('vrpeer').avatar.label.getWorldPosition(new __h.T.Vector3())); });
  const o1 = await watch((s) => s.open && s.for === 'vrpeer');
  check('C1 right laser on the plate: the card opens, for that person, by hover', o1.ok && o1.s.by === 'hover', J(o1.s));
  const geo = await ev(pg, async () => {
    const T = __h.T, m = __h.pc.plateCardMesh(), card = document.getElementById('platecard'), lab = EW.remotes.get('vrpeer').avatar.label;
    const rastered = await __h.until(() => m?.material.map.lastUpdate > 0 && !m.material.map.scheduleUpdate, 12);   // the card's raster landed (C7 needs it: bot #453 10)
    const eye = EW.camera.getWorldPosition(new T.Vector3()), P = lab.getWorldPosition(new T.Vector3());
    const f = P.clone().sub(eye), dist = f.length(); const r = f.clone().cross(new T.Vector3(0, 1, 0)).normalize(); f.normalize();
    const mp = m.getWorldPosition(new T.Vector3()), off = mp.clone().sub(P);
    const ls = lab.getWorldScale(new T.Vector3()), hw = ls.x * (lab.userData.pill ?? 0.5) / 2;
    const w = card.offsetWidth, h = card.offsetHeight, s = m.scale.x / 1000;
    const meshW = m.geometry.parameters.width * m.scale.x;
    const nz = new T.Vector3(0, 0, 1).applyQuaternion(m.getWorldQuaternion(new T.Quaternion()));
    const toEye = eye.clone().sub(mp).normalize();
    const cv = m.material.map.image, px = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
    let solid = 0, bright = 0; for (let i = 0; i < px.length; i += 4) { if (px[i + 3] > 200) solid++; if (px[i + 3] > 200 && Math.max(px[i], px[i + 1], px[i + 2]) > 150) bright++; }
    const hand = __h.xr.xrHands().right, ray0 = new T.Vector3().setFromMatrixPosition(hand.ray.matrixWorld);
    const mb = card.querySelector('[data-act=mention]');
    return { rastered, inScene: m.parent === EW.scene, visible: m.visible, node: !!m.material.isNodeMaterial && !!m.material.outputNode,
      depthCard: +mp.clone().sub(eye).dot(f).toFixed(3), depthPlate: +P.clone().sub(eye).dot(f).toFixed(3),
      along: +off.dot(r).toFixed(3), want: +(hw + (10 + w / 2) * s).toFixed(3), up: +off.y.toFixed(3), rightOfPill: +(off.dot(r) - meshW / 2 - hw).toFixed(3),
      facing: +nz.dot(toEye).toFixed(4), upright: +Math.abs(new T.Vector3(1, 0, 0).applyQuaternion(m.getWorldQuaternion(new T.Quaternion())).y).toFixed(4),
      radPerPx: +(meshW / w / dist).toFixed(5), raster: +(cv.width / w).toFixed(2), solid: +(solid / (cv.width * cv.height)).toFixed(3), bright,
      xr: card.dataset.xr !== undefined, mention: mb ? getComputedStyle(mb).display : 'absent', text: card.textContent.replace(/\s+/g, ' ').trim(), offDesk: card.getBoundingClientRect().right < 0,
      laser: { vis: hand.laser.visible, len: +hand.laser.scale.z.toFixed(3), op: hand.laser.userData.opacity.value, want: +ray0.distanceTo(P).toFixed(3) } };
  });
  console.log(`  · ${at()} card`, J(geo));
  check('C2 …the laser draws out to the plate at full strength', geo.laser.vis && Math.abs(geo.laser.len - geo.laser.want) < 0.1 && geo.laser.op >= 0.85, J(geo.laser));
  check('C3 card quad: the real #platecard on a quad in the scene, with the panels\' colour material', geo.inScene && geo.visible && geo.node, J(geo));
  check('C4 …beside the plate: right of the pill by the gap, level with it, at the plate\'s depth',
    Math.abs(geo.along - geo.want) < 0.01 && geo.rightOfPill > 0 && Math.abs(geo.up) < 0.01 && Math.abs(geo.depthCard - geo.depthPlate) < 0.01, J(geo));
  check('C5 …facing the eye, upright (no roll)', geo.facing > 0.995 && geo.upright < 0.01, J({ facing: geo.facing, upright: geo.upright }));
  check('C6 …at the panels\' angular size (0.002 rad per CSS px), rasterised at 2.5 px per CSS px', Math.abs(geo.radPerPx - 0.002) < 0.0001 && Math.abs(geo.raster - 2.5) < 0.05, J({ radPerPx: geo.radPerPx, raster: geo.raster }));
  check('C7 …drawn: its raster landed, an opaque card with ink on it (not an empty or faded raster)', geo.rastered === true && geo.solid > 0.8 && geo.bright > 200, J({ rastered: geo.rastered, solid: geo.solid, bright: geo.bright }));
  check('C8 rows: name, mic off, headphones off, not in VR', /vrpeer/.test(geo.text) && /mic off/.test(geo.text) && /headphones off/.test(geo.text) && /not in VR/.test(geo.text), geo.text);
  // the buttons row shows in VR (d48157cc2: the person menu's "⋯"); "mention" types into the desktop chat box, so it is there and hidden
  check('C9 …its "mention" button is on the card and hidden in VR; the DOM card is off the desktop mirror', geo.xr && geo.mention === 'none' && geo.offDesk, J({ xr: geo.xr, mention: geo.mention, offDesk: geo.offDesk }));
  await ev(pg, () => __h.down('right'));
  const c1 = await watch((s) => !s.open);
  const m1 = await ev(pg, () => __h.pc.plateCardMesh()?.visible ?? null);
  check('C10 aiming away closes the card (and hides its quad)', c1.ok && m1 === false, J({ s: c1.s, mesh: m1 }));

  if (FULL) {
  // ---- 6. nameplates: hover, stickiness through a drift, let go past the margin --------------------------------------------
  await ev(pg, async () => { __h.dq.domQuadShow('settings', false); __h.prefs.setXrPref('pointerVisibility', 'contextual'); __h.down('right'); await __h.frames(4); });
  const spot = await ev(pg, () => { const h = __h.head(), me = EW.myState.pos; const p = h.p.clone().addScaledVector(h.f, 3); return [p.x, me.y, p.z]; });
  P.pose = { ...P.pose, p: spot };
  await pg.waitForFunction(() => { const r = EW.remotes.get('vrpeer'); return r?.avatar?.label && !r.loading; }, null, { timeout: 90000 });
  await ev(pg, async () => { let last = EW.remotes.get('vrpeer')?.avatar, since = performance.now();
    while (performance.now() - since < 2000) { await new Promise((tick) => setTimeout(tick, 100)); const now = EW.remotes.get('vrpeer')?.avatar; if (now !== last || EW.remotes.get('vrpeer')?.loading) { last = now; since = performance.now(); } }
    await __h.frames(4); });
  const plate = await ev(pg, async () => {
    const H = __h, T = H.T, lab = EW.remotes.get('vrpeer').avatar.label;
    const from = H.handFrom('right'), P0 = lab.getWorldPosition(new T.Vector3());
    // drift to the LEFT: the card opens on the plate's right, and the laser on the card counts as on the plate (by design)
    const eye = EW.camera.getWorldPosition(new T.Vector3()), r = P0.clone().sub(eye).cross(new T.Vector3(0, 1, 0)).normalize().negate();
    const hw = lab.getWorldScale(new T.Vector3()).x * (lab.userData.pill ?? 0.5) / 2;
    const D = from.distanceTo(P0), slack = H.xp.PLATE_GETON_RAD * D, STAY = H.xp.STICK_STAY_RAD;
    const at = (m) => P0.clone().addScaledVector(r, m);
    const sample = async (p, n = 8) => { H.aim('right', from, p); await H.frames(n); const d = H.dbg(), s = H.state(); return { held: d.held?.key ?? null, bent: d.bent, hover: s.hoverId, open: s.open }; };
    const out = { D: +D.toFixed(2), hw: +hw.toFixed(3), slack: +slack.toFixed(3), occluded: !!lab.userData.occluded };
    out.centre = await sample(at(0), 10);
    { const d = H.dbg().dot, p = new T.Vector3().fromArray(d.pos), n = new T.Vector3().fromArray(d.normal), e = EW.renderer.xr.getCamera().getWorldPosition(new T.Vector3());
      const rayDir = P0.clone().sub(from).normalize(), onRay = p.clone().sub(from).cross(rayDir).length();
      out.dot = { visible: d.visible, toPlate: +Math.abs(p.clone().sub(P0).dot(e.clone().sub(P0).normalize())).toFixed(3), onRay: +onRay.toFixed(4), facingEye: +n.dot(e.clone().sub(p).normalize()).toFixed(4) }; }
    out.edge = await sample(at(hw - 0.005), 8);
    // off the pill AND past its get-on slack, but within the stay margin of the last point on it (the edge)
    out.nearOff = await sample(at(hw + slack + 0.3 * STAY * D), 8);
    out.nearOffRaw = H.pc.platePick({ matrixWorld: new T.Matrix4().compose(from, new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 0, -1), at(hw + slack + 0.3 * STAY * D).sub(from).normalize()), new T.Vector3(1, 1, 1)) }, EW.renderer.xr.getCamera())?.id ?? null;
    out.far = await sample(at(hw + slack + 1.6 * STAY * D), 8);
    // the card is up after the hover delay while the laser held on; aim away and it goes
    H.down('right'); await H.frames(6);
    return out;
  });
  console.log(`  · ${at()} plate`, J(plate));
  check('nameplate: the laser on the pill holds the plate and hovers it', plate.centre.held === 'plate:vrpeer' && plate.centre.hover === 'vrpeer' && !plate.occluded, J(plate));
  check('the dot on a nameplate: on the laser at the plate\'s depth, facing the eye', plate.dot.visible && plate.dot.onRay < 0.01 && plate.dot.toPlate < 0.05 && plate.dot.facingEye > 0.999, J(plate.dot));
  check('…drifting off the pill past its get-on slack (the raw ray finds nothing), within the stay margin: still held, still hovered', plate.nearOffRaw === null && plate.nearOff.held === 'plate:vrpeer' && plate.nearOff.bent && plate.nearOff.hover === 'vrpeer', J(plate));
  check('…past the stay margin: let go, no hover', plate.far.held === null && plate.far.hover !== 'vrpeer', J(plate.far));

  // ---- 6b. the LEFT hand alone (G2-005): with the right controller gone, the left laser still clicks a panel control ----
  const solo = await ev(pg, async () => {
    const dq = __h.dq, dev = window.__iwerDevice, sess = EW.renderer.xr.getSession();
    const sides = () => [...sess.inputSources].map((s) => s.handedness).sort().join(',');
    for (const q of dq.domQuadIds()) dq.domQuadShow(q, q === 'settings');
    await __h.frames(3);
    const tab = document.getElementById('sec-vr-tab'); tab.scrollIntoView({ block: 'nearest', inline: 'center' }); await __h.frames(2);
    const r = __h.rectIn('settings', tab);
    __h.down('right');
    dev.controllers.right.connected = false;
    const t0 = performance.now(); while (sides() !== 'left' && performance.now() - t0 < 5000) await __h.frames(1);
    const only = sides();
    const before = __h.clicksOn(tab);
    __h.aimAt('left', 'settings', r.cx, r.cy); await __h.frames(8);
    const heldBefore = __h.dbg('left').held, beam = __h.xr.xrHands().left.laser.visible;
    await __h.pull('left');
    const clicked = __h.clicksOn(tab) - before;
    __h.down('left');
    dev.controllers.right.connected = true;
    const t1 = performance.now(); while (sides() !== 'left,right' && performance.now() - t1 < 5000) await __h.frames(1);
    return { only, beam, heldBefore, clicked, back: sides() };
  });
  await pause('a re-added source is untrusted for 700 ms (xr.js inputsSettledAt)', 1200);
  console.log(`  · ${at()} left alone`, J(solo));
  check('stage: the right controller is disconnected (only a left input source)', solo.only === 'left', J(solo));
  check('the left hand alone: its laser holds a panel control and its trigger clicks it (G2-005)', solo.beam && solo.heldBefore?.kind === 'panel' && solo.clicked === 1, J(solo));

  // ---- 6c. the right hand drops while carrying a panel: the panel is put down, and the left hand can grab it ----------
  const drop = await ev(pg, async ({ bg }) => {
    const H = __h, dq = H.dq, dev = window.__iwerDevice, sess = EW.renderer.xr.getSession(), out = {};
    const sides = () => [...sess.inputSources].map((s) => s.handedness).sort().join(',');
    for (const q of dq.domQuadIds()) dq.domQuadShow(q, q === 'settings');
    await H.frames(3);
    const mesh = H.meshOf('settings');
    H.down('left'); H.aimAt('right', 'settings', bg.x, bg.y); await H.frames(8);
    H.btn('right', 'squeeze', 1); await H.frames(5); out.carried = H.held();
    dev.controllers.right.connected = false;
    const t0 = performance.now(); while (sides() !== 'left' && performance.now() - t0 < 5000) await H.frames(1);
    await H.frames(3); out.only = sides(); out.afterDrop = H.held(); out.onRig = mesh.parent === H.xr.xrRig();
    H.aimAt('left', 'settings', bg.x, bg.y); await H.frames(8);
    H.btn('left', 'squeeze', 1); await H.frames(5); out.leftTook = H.held(); out.inLeft = mesh.parent === H.xr.xrHands().left.grip;
    H.btn('left', 'squeeze', 0); await H.frames(5); out.leftPut = H.held();
    H.btn('right', 'squeeze', 0); H.down('left');
    dev.controllers.right.connected = true;
    const t1 = performance.now(); while (sides() !== 'left,right' && performance.now() - t1 < 5000) await H.frames(1);
    return out;
  }, { bg: spots.bg });
  await pause('a re-added source is untrusted for 700 ms (xr.js inputsSettledAt)', 1200);
  console.log(`  · ${at()} right dropped while carrying`, J(drop));
  check('stage: the right hand carried the panel, then only a left input source', drop.carried === 'settings' && drop.only === 'left', J(drop));
  check('a right controller dropped while carrying a panel puts it down (back on the rig)', drop.afterDrop === null && drop.onRig, J(drop));
  check('…and the left hand can then grab and place it', drop.leftTook === 'settings' && drop.inLeft && drop.leftPut === null, J(drop));

  }
  // ---- 7. leave VR; the setting survives a reload --------------------------------------------------------------------
  await ev(pg, () => { __h.prefs.setXrPref('pointerVisibility', 'always'); __h.xr.leaveVR('probe'); });
  await pg.waitForFunction(() => !EW.renderer.xr.isPresenting, null, { timeout: 30000, polling: 250 });
  const gone = await ev(pg, () => { const hs = __h.xr.xrHands(); return { beams: ['left', 'right'].map((k) => !!hs[k]?.laser.parent), held: __h.xr.xrDebug().held }; });
  check('leaving VR takes the beams out of the scene', !gone.beams.some(Boolean) && gone.held === null, J(gone));
  check('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  // IWER's null eye framebuffer is client/lib/xr/xr_nullfb.js's: its WeakMap error is a regression here, not an artifact
  const other = conErrs.filter((t) => !/401|whoami/.test(t));
  check('no console errors', other.length === 0, other.slice(0, 3).join(' | '));
  if (FULL) {
  await pg.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await pg.waitForFunction(() => !!globalThis.EW?.me?.(), null, { timeout: 120000 });
  const re = await ev(pg, async () => { const xr = await import('./lib/xr/xr-prefs.js'); return { pref: xr.xrPrefs.pointerVisibility, sel: document.getElementById('vr-pointer-visibility')?.value ?? '(row not built until the section opens)' }; });
  check('the setting persists across a reload (the other VR prefs\' storage)', re.pref === 'always', J(re));
  }
} catch (e) { check('probe ran', false, e?.stack?.split('\n').slice(0, 3).join(' ') ?? String(e)); }
finally {
  for (const p of peers) { clearInterval(p.timer); try { p.ws.close(); } catch {} }
  try { await browser?.close(); } catch {}
  try { await world.close(); } catch {}
}
done();
