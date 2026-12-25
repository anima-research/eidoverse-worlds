// gate: lane=browser
// xr-session-probe — one IWER session in the real client (?xr=1, the real visor), carrying what four probes each booted
// a Chrome for (ungated step 6, 12-06): render errors, the ring's glyphs, a dropdown inside a quad, and a panel press,
// drag and release. Empty world, clouds off (headless draws on the CPU).
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/xr-session-probe.mjs
//
// R  render (was xr-render-errors-probe): every IWER session used to log `frame render TypeError: Invalid value used
//    as weak map key at WebGLState.drawBuffers` ~0.5 s after entry. The emulator's XRWebGLLayer.framebuffer is null and
//    three r186's WebGL backend keys a WeakMap on it (xr-null-fb.js); the throw landed between `xr.enabled = false;
//    autoClear = false` and their restore, so later frames drew the desktop camera, not the eyes. Checked over the
//    session: no `frame …` report, XR and autoClear still on, XR-target draws >= app frames, and the fix installed only
//    because this session's layer framebuffer is null (the unit half is the gated xr-nullfb).
// G  ring (was xr-ring-probe): every slot on the VR ring draws its glyph (debug/world/chat drew blank discs: the ring
//    read only entry.icon), every pinned panel's ring entry has an icon, and the focus label draws over the slots, in
//    the ring's centre. Waits until every slot has ink (svg glyphs load async), not a frame count.
// D  dropdown (was xr-dropdown-probe): a house dropdown in a VR panel opens INSIDE the quad and a trigger picks an
//    option (the list used to be appended to <body>, outside the frame HTMLMesh rasterises), and a trigger on a
//    checkbox toggles it exactly once. The clicks go through domQuadsPick, the laser path the trigger uses. The list in
//    the quad and the option picked are read once, in xr-pointer's settings row (a real laser and trigger).
// P  press (was xr-panel-drag-probe): a trigger on EMPTY panel space is a press: drag it and the panel scrolls with the
//    laser, release without dragging and it clicks; a checkbox clicks on release, and a drag started on it scrolls
//    instead. Through domQuadsPress/Drag/Release, the path xr.js drives from the trigger.
// L  limp: a body that goes limp in the headset lies on the ground, and so does your own floor.
// E  glow (render/vr-glow.js): a PC headset's eyes get it, no blur tap leaves its own eye, and a panel stays as authored.
// X  resolution (was xr-res-probe): Settings › VR › resolution, stored as 70 before boot, is the factor three asks for and
//    the session layer is created with; the row offers the four choices in order. One factor, one session (it is read
//    once at entry); XR_RES_SCALES itself is xrpixelratio-test's row.
// Every wait is on the page's own state (byFrame: a condition, polled once a frame, with a cap).
// The mutant each row was seen red on: this file's commit messages (git log -- test/client/xr-session-probe.mjs).
import { launchBrowser, ownedWorld, checker, iwerInit, visorShown, enterVR, xrGLOrNa, evalTimeout } from '../harness/probe-harness.mjs';
const C = checker(), { check, done } = C;
const FRAMES = 20;   // session frames the render rows need at the least (the old throw came ~0.5 s in)
const { browser, page } = await launchBrowser();
await xrGLOrNa('xr-session', page, C, () => browser.close());

const world = await ownedWorld({ env: { SKIP_OPT_SWEEP: '1' } });
const pg = await page();
// a pinned main thread must print a line, not hang the run
const ev = (fn, arg, ms) => evalTimeout(pg, fn, arg, ms);
await iwerInit(pg, { cloud: 'off' });
await pg.addInitScript(() => {
  if (window.__probe) return;
  if (!window.__iwerDevice) { window.__probe = { fatal: 'IWER did not load' }; return; }
  window.__probe = { grants: 0, sessionFrames: 0 };
  const real = navigator.xr.requestSession.bind(navigator.xr);
  navigator.xr.requestSession = async (...a) => {
    const s = await real(...a); window.__probe.grants++;
    const sRaf = s.requestAnimationFrame.bind(s);
    s.requestAnimationFrame = (cb) => sRaf((t, fr) => { window.__probe.sessionFrames++; return cb(t, fr); });
    return s;
  };
  // X: the layer the session asks the runtime for (rows X)
  window.__layerAsk = [];
  const L = window.XRWebGLLayer;
  if (L) window.XRWebGLLayer = class extends L { constructor(s, g, init) { super(s, g, init); window.__layerAsk.push(['base', init?.framebufferScaleFactor ?? null]); } };
  const B = window.XRWebGLBinding?.prototype;
  if (B?.createProjectionLayer) { const f = B.createProjectionLayer; B.createProjectionLayer = function (init) { window.__layerAsk.push(['proj', init?.scaleFactor ?? null]); return f.call(this, init); }; }
  try { localStorage.setItem('ew-xr-prefs', JSON.stringify({ res: '70' })); } catch {}   // X: Settings › VR › resolution 70%, stored before boot
  // a condition polled once a frame, with a cap: every in-page wait below. The cap is a timer too, so it holds when the
  // frames stop (a stalled clock returns the last value at the cap, for the row to report, not the evaluate's timeout; bot #453 8)
  globalThis.__byFrame = async (f, ms = 10000) => { const t0 = performance.now(); let v;
    while (!(v = f()) && performance.now() - t0 < ms) await new Promise((r) => { const t = setTimeout(r, Math.max(0, ms - (performance.now() - t0))); requestAnimationFrame(() => { clearTimeout(t); r(); }); });
    return v; };
});
const frameErrs = [], pageErrs = [];
pg.on('pageerror', (e) => pageErrs.push(String(e)));
pg.on('console', (m) => { if (m.type() === 'error' && /^frame \S+ /.test(m.text())) frameErrs.push(m.text().replace(/\s+/g, ' ').slice(0, 300)); });
pg.on('dialog', (d) => d.dismiss().catch(() => {}));

try {
  await pg.goto(`${world.origin}/?world=staging&name=xrsession&key=${world.key}&xr=1&xrglow=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await visorShown(pg, { timeout: 120000 });
  // ── R, before entry: the backend, the fix armed and not installed; the eye output's drawBuffers counted ──
  const boot = await ev(async () => {
    const { renderer, backendName } = await import('./lib/core.js');
    const had = !!globalThis.__xrNullFb && !globalThis.__xrNullFb.installed;
    const st = renderer.backend.state, od = st.drawBuffers;
    window.__probe.xrDraws = 0;
    st.drawBuffers = function (rc, fb) { if (rc?.renderTarget?.isXRRenderTarget) window.__probe.xrDraws++; return od.call(this, rc, fb); };
    // R7 counts app frames from three's sessionstart (its renderer bound to the session), not the grant: a desktop frame
    // between the two has no eye to draw (bot #453 7)
    renderer.xr.addEventListener('sessionstart', () => { window.__probe.frameAtStart = globalThis.__perf?.frameNo ?? NaN; });
    return { fatal: window.__probe?.fatal ?? null, backend: backendName(), armed: had };
  });
  check('R1 booted on the WebGL backend with the visor showing (a headset\'s path)', !boot.fatal && boot.backend === 'webgl', JSON.stringify(boot));
  check('R2 gated: before any session the null-framebuffer fix is armed but nothing is patched', boot.armed, JSON.stringify(boot));
  const deskErrs = frameErrs.length;
  await enterVR(pg);

  // ── G: the ring ──
  const g = await ev(async () => {
    const xr = await import('./lib/xr/xr.js'); const ui = await import('./lib/ui/dock.js');
    const pins = ui.dockPins().map((p) => ({ id: p.id, icon: p.icon ?? null }));
    const entries = xr.radialEntries(); const ring = xr.makeRadial(entries);
    // a slot "draws its glyph" when its canvas has ink INSIDE the disc beyond the plain panel fill: pixels that differ
    // from the disc colour in the central 60x60 (the glyph box). svg glyphs land when their image loads (xr.js svgImage)
    const ink = () => ring.slots.map((m, i) => {
      const e = entries[i]; if (e.spacer) return null;
      const d = m.material.map.image.getContext('2d').getImageData(34, 34, 60, 60).data;
      let n = 0; for (let k = 0; k < d.length; k += 4) if (Math.abs(d[k] - 5) + Math.abs(d[k + 1] - 20) + Math.abs(d[k + 2] - 20) > 60) n++;
      return { label: e.label, n };
    }).filter(Boolean);
    await globalThis.__byFrame(() => ink().every((s) => s.n >= 30), 20000);
    const maxSlot = Math.max(...ring.slots.map((m) => m.renderOrder));
    return { pins, ink: ink(), labelOrder: ring.label.mesh.renderOrder, maxSlot, labelPos: ring.label.mesh.position.toArray().map((v) => +v.toFixed(3)) };
  });
  console.log('  · ring', JSON.stringify(g));
  const blank = g.ink.filter((s) => s.n < 30).map((s) => s.label);
  check('G1 every ring slot draws a glyph (no blank discs)', g.ink.length > 0 && blank.length === 0, `blank: ${blank.join(', ') || 'none'} of ${g.ink.length}`);
  check('G2 (setup) the ring has pins beyond debug/world/chat, and every pin has an icon', g.pins.some((p) => !['debug', 'world', 'chat'].includes(p.id)) && g.pins.every((p) => !!p.icon),
    JSON.stringify(g.pins));
  check('G3 the focus label draws after every slot', g.labelOrder > g.maxSlot, `${g.labelOrder} vs ${g.maxSlot}`);
  check('G4 …from the ring\'s centre, clear of the 6 o\'clock icon', Math.abs(g.labelPos[0]) < 1e-3 && Math.abs(g.labelPos[1]) < 1e-3, JSON.stringify(g.labelPos));

  // the laser helpers both D and P use: a ray aimed at DOM point (px, py) of quad `id` (CSS px from the frame's top-left)
  await ev(async () => {
    const dq = await import('./lib/xr/dom-quad.js'); const THREE = await import('three');
    const meshOf = (id) => dq.domQuadMesh(id);
    const rayAt = (id, px, py) => {
      const mesh = meshOf(id), fr = dq.domQuadTexture(id).dom.getBoundingClientRect();
      const u = px / fr.width, v = py / fr.height;
      const { width: W, height: H } = mesh.geometry.parameters;
      mesh.updateMatrixWorld(true);
      const p = mesh.localToWorld(new THREE.Vector3((u - 0.5) * W, (0.5 - v) * H, 0));
      const q = new THREE.Quaternion(); mesh.getWorldQuaternion(q);
      const n = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
      return { matrixWorld: new THREE.Matrix4().compose(p.clone().addScaledVector(n, 0.5), q, new THREE.Vector3(1, 1, 1)) };
    };
    const rayAtEl = (id, el) => { const fr = dq.domQuadTexture(id).dom.getBoundingClientRect(), er = el.getBoundingClientRect();
      return rayAt(id, er.left + er.width / 2 - fr.left, er.top + er.height / 2 - fr.top); };
    globalThis.__q = { dq, THREE, meshOf, rayAt, rayAtEl, pull: (id, el) => dq.domQuadsPick(rayAtEl(id, el), true) };
    dq.domQuadsSetShown(true);
    await globalThis.__byFrame(() => dq.domQuadIds().length > 0 && dq.domQuadIds().every((id) => dq.domQuadMesh(id)?.parent));
  });

  // ── D: a house dropdown inside a quad ──
  const d = await ev(async () => {
    const { dq, pull } = globalThis.__q;
    // open the world panel's sky section the way a person does (a trigger on its heading), then find its dropdown
    const wdom = dq.domQuadTexture('world')?.dom;
    const skyHead = [...(wdom?.querySelectorAll('button.head') ?? [])].find((b) => /sky/i.test(b.textContent));
    if (skyHead) pull('world', skyHead);
    const found = () => { for (const qid of dq.domQuadIds()) { const b = dq.domQuadTexture(qid)?.dom?.querySelector('button.dd:not([disabled])'); if (b && b.getBoundingClientRect().height > 0) return { id: qid, btn: b }; } return null; };
    const f = await globalThis.__byFrame(found, 5000);
    if (!f) return { none: dq.domQuadIds() };
    const { id, btn } = f;
    const sel = btn.previousElementSibling; const before = sel.value;
    const hit1 = pull(id, btn);
    const pop = await globalThis.__byFrame(() => document.querySelector('.dd-pop'), 5000);
    const dom = dq.domQuadTexture(id).dom;
    const inQuad = !!pop && dom.contains(pop);
    const pr = pop?.getBoundingClientRect(), fr = dom.getBoundingClientRect();
    const inside = !!pr && pr.top >= fr.top - 1 && pr.bottom <= fr.bottom + 1 && pr.left >= fr.left - 1 && pr.right <= fr.right + 1;
    const target = [...(pop?.querySelectorAll('.dd-opt:not(.on):not([disabled])') ?? [])][0];
    const want = target?.textContent;
    const hit2 = target ? pull(id, target) : null;
    await globalThis.__byFrame(() => sel.value !== before && !document.querySelector('.dd-pop'), 5000);
    // the same pick path on a checkbox: exactly ONE activation (the old every-element walk could hit label AND input)
    const cb = [...(dq.domQuadTexture('debug')?.dom?.querySelectorAll('input[type=checkbox]') ?? [])].find((c) => c.getBoundingClientRect().height > 0);
    let cbFlip = null, cbClicks = null;
    if (cb) { let n = 0; const on = () => n++; cb.addEventListener('click', on, true);
      const was = cb.checked; pull('debug', cb); cbFlip = cb.checked !== was; cbClicks = n; cb.removeEventListener('click', on, true); if (cbFlip) cb.click(); }
    return { id, hit1, inQuad, inside, hit2, before, after: sel.value, want, closed: !document.querySelector('.dd-pop'), cb: !!cb, cbFlip, cbClicks };
  });
  console.log('  · dropdown', JSON.stringify(d));
  // (no D1 row: with no dropdown found the evaluate returns { none }, and D3 and D5 are red on their hit1/hit2 reads)
  // D2 (the list opens inside the quad) and D4 (a trigger on an option picks it) are xr-pointer's settings row now: a real
  // laser and trigger on Settings › VR's dropdown, the list in the quad, the option chosen and stored (12-07)
  check('D3 a VR panel has a house dropdown, and the trigger on it opens its list inside the panel\'s own DOM (what its texture draws) and bounds (nothing clipped off it)', d.hit1 != null && d.inQuad && d.inside, JSON.stringify(d));
  check('D5 a trigger on an option row closes the list', d.hit2 != null && d.closed, `${d.before} → ${d.after} (wanted ${d.want})`);
  check('D6 a trigger on a checkbox toggles it exactly once', d.cb && d.cbFlip === true && d.cbClicks === 1, JSON.stringify({ cb: d.cb, flip: d.cbFlip, clicks: d.cbClicks }));

  // ── P: a press, a drag and a release on a panel ──
  const r = await ev(async () => {
    const { dq, meshOf, rayAt } = globalThis.__q;
    dq.domQuadsSetShown(true);
    // the first quad with a scrollable box that has room to scroll
    let id = null, box = null;
    for (const qid of dq.domQuadIds()) {
      const dom = dq.domQuadTexture(qid)?.dom; if (!dom) continue;
      const cands = [dom, ...dom.querySelectorAll('*')].filter((e) => e.scrollHeight > e.clientHeight + 40 && /(auto|scroll)/.test(getComputedStyle(e).overflowY) && e.getBoundingClientRect().height > 60);
      if (cands.length) { id = qid; box = cands[0]; break; }
    }
    if (!box) return { none: dq.domQuadIds() };
    // only the panel under test: shown together, the quads overlap in this layout and the front one rightly takes the ray
    for (const q of dq.domQuadIds()) dq.domQuadShow(q, q === id);
    const dom = dq.domQuadTexture(id).dom, fr = dom.getBoundingClientRect(), br = box.getBoundingClientRect();
    // an empty spot inside the box: walk a column until elementAt lands on a non-interactive element
    const INTERACTIVE = 'a[href],button,input,select,textarea,label,summary,[role=button],[role=checkbox],[role=slider],[onclick]';
    const tex = dq.domQuadTexture(id);
    let spot = null;
    for (let y = br.top + br.height * 0.3; y < br.bottom - 10 && !spot; y += 6)
      for (let x = br.left + 8; x < br.right - 8; x += 12) {
        const el = tex.elementAt((x - fr.left) / fr.width, (y - fr.top) / fr.height);
        if (el && box.contains(el) && !el.closest(INTERACTIVE)) { spot = { x: x - fr.left, y: y - fr.top }; break; }
      }
    if (!spot) return { nospot: id };
    let clicks = 0; const onClick = () => clicks++; dom.addEventListener('click', onClick, true);
    // 1. press on empty space, drag the laser UP 60 px in 6 steps: the box scrolls DOWN about that much, and no click
    box.scrollTop = 0; const s0 = box.scrollTop;
    const pr = dq.domQuadsPress(rayAt(id, spot.x, spot.y));
    if (!pr?.press) return { nopress: { id, spot, pr: pr && { dist: pr.dist } } };
    for (let i = 1; i <= 6; i++) dq.domQuadsDrag(rayAt(id, spot.x, spot.y - i * 10), pr.press);
    dq.domQuadsRelease(pr.press);
    const s1 = box.scrollTop, clicksAfterDrag = clicks;
    // 2. a tap (press + release, hand tremor under the threshold) on the same spot: a click, no scroll. Scrolled back
    // first: the drag moved other content under the spot
    box.scrollTop = 0; const sTap = box.scrollTop;
    const pr2 = dq.domQuadsPress(rayAt(id, spot.x, spot.y));
    for (let i = 0; i < 30; i++) dq.domQuadsDrag(rayAt(id, spot.x, spot.y + (i % 2 ? 6 : -6)), pr2.press);   // 30 frames wandering ±6 px (~180 px of travel summed)
    dq.domQuadsRelease(pr2.press);
    const s2 = box.scrollTop - sTap, clicksAfterTap = clicks;
    // 3. a grab that takes over a press cancels it: no click
    box.scrollTop = 0;
    const pr3 = dq.domQuadsPress(rayAt(id, spot.x, spot.y));
    dq.domQuadsRelease(pr3.press, true);
    const clicksAfterCancel = clicks;
    // 3b. B/Y (the quick hide) while the trigger is held: the release must not click what it hid (G2-020)
    const pr3b = dq.domQuadsPress(rayAt(id, spot.x, spot.y));
    const hid = dq.domQuadsHideToggle();
    dq.domQuadsRelease(pr3b.press);
    const clicksAfterHide = clicks;
    if (hid) dq.domQuadsHideToggle();   // and back, for the rows below
    dom.removeEventListener('click', onClick, true);
    // 4. a checkbox is a press like anything else (review P2): it toggles on RELEASE, exactly once, and a drag that
    //    starts on it scrolls instead of toggling (the debug panel is mostly checkbox rows)
    let cb = null; const out = {};
    for (const qid of dq.domQuadIds()) { const c = [...(dq.domQuadTexture(qid)?.dom?.querySelectorAll('input[type=checkbox]') ?? [])].find((e) => e.getBoundingClientRect().height > 0); if (c) { cb = { qid, c }; break; } }
    if (cb) {
      for (const q of dq.domQuadIds()) dq.domQuadShow(q, q === cb.qid);
      const f = dq.domQuadTexture(cb.qid).dom.getBoundingClientRect(), rc = cb.c.getBoundingClientRect(), was = cb.c.checked;
      const cx = rc.left + rc.width / 2 - f.left, cy = rc.top + rc.height / 2 - f.top;
      let n4 = 0; const c4 = () => n4++; cb.c.addEventListener('click', c4, true);   // count activations, not parity (#470)
      const p4 = dq.domQuadsPress(rayAt(cb.qid, cx, cy));
      out.early = cb.c.checked !== was || n4 > 0; out.pending = !!p4?.press;   // press, release and click are synchronous (dom-quad.js fire)
      if (p4?.press) dq.domQuadsRelease(p4.press);
      out.flip = cb.c.checked !== was; out.clicks = n4; cb.c.removeEventListener('click', c4, true);
      if (out.flip) cb.c.click();
      const was2 = cb.c.checked;
      // the box a drag from the checkbox scrolls: its nearest scrollable ancestor
      const sb = (() => { let e = cb.c; while (e && !(e.scrollHeight > e.clientHeight && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement; return e; })();
      const cbS0 = sb ? sb.scrollTop : null;
      let n5 = 0; const c5 = () => n5++; cb.c.addEventListener('click', c5, true);
      const p5 = dq.domQuadsPress(rayAt(cb.qid, cx, cy));
      if (p5?.press) for (let i = 1; i <= 6; i++) dq.domQuadsDrag(rayAt(cb.qid, cx, cy - i * 10), p5.press);
      out.dragging = !!p5?.press?.dragging;
      if (p5?.press) dq.domQuadsRelease(p5.press);
      out.scrolled = sb ? sb.scrollTop - cbS0 : null;
      out.dragFlip = cb.c.checked !== was2; out.dragClicks = n5; cb.c.removeEventListener('click', c5, true);
      if (out.dragFlip) cb.c.click();
      if (sb) sb.scrollTop = cbS0;
      // content that moves under a held press (a chat line arriving) must not turn the release into a click on
      // whatever is there now (Greptile #206): press the checkbox, shift it 60 px down, release: no click anywhere
      const d6 = dq.domQuadTexture(cb.qid).dom; let moved = 0; const onMoved = () => moved++;
      d6.addEventListener('click', onMoved, true);
      const was3 = cb.c.checked, p6 = dq.domQuadsPress(rayAt(cb.qid, cx, cy));
      const mv = p6?.press?.el ?? cb.c;   // move what the press actually hit, not what we aimed at
      const keepPos = mv.style.position, keepTop = mv.style.top;
      mv.style.position = 'relative'; mv.style.top = '60px';
      if (p6?.press) dq.domQuadsRelease(p6.press);
      mv.style.position = keepPos; mv.style.top = keepTop;
      d6.removeEventListener('click', onMoved, true);
      out.moved = { pressed: !!p6?.press, clicks: moved, flipped: cb.c.checked !== was3 };
      if (out.moved.flipped) cb.c.click();
    }
    // rounded corners: the raster leaves a frame's border-radius corners clear, and the material cuts them out
    let corner = null;
    { const t = dq.domQuadTexture(id), c = t.image; try { corner = { a: c.getContext('2d').getImageData(1, 1, 1, 1).data[3], test: meshOf(id).material.alphaTest, radius: getComputedStyle(t.dom).borderTopLeftRadius }; } catch (e) { corner = { err: String(e) }; } }
    return { id, spot, s0, s1, s2, clicksAfterDrag, clicksAfterTap, clicksAfterCancel, hid, clicksAfterHide, cb: !!cb, ...Object.fromEntries(Object.entries(out).map(([k, v]) => [`cb_${k}`, v])), corner };
  });
  console.log('  · press', JSON.stringify(r));
  check('P1 a VR panel has a scrollable box to test', !r.none && !r.nospot && !r.nopress, JSON.stringify(r));
  check('P2 trigger-drag on empty space scrolls the box with the laser (≈50 px for a 60 px drag, after the DRAG_PX threshold)', r.s1 - r.s0 >= 40 && r.s1 - r.s0 <= 70, `${r.s0} → ${r.s1}`);
  check('P3 …and that drag is not a click', r.clicksAfterDrag === 0, r.clicksAfterDrag);
  check('P4 a tap (jitter under the threshold) is a click, and does not scroll', r.clicksAfterTap === 1 && r.s2 === 0, JSON.stringify({ clicks: r.clicksAfterTap, moved: r.s2 }));
  check('P5 a grab that takes over a press cancels its click', r.clicksAfterCancel === 1, r.clicksAfterCancel);
  check('P6 B/Y hiding the panels under a held press cancels its click (G2-020)', r.hid === true && r.clicksAfterHide === r.clicksAfterCancel, JSON.stringify({ hid: r.hid, before: r.clicksAfterCancel, after: r.clicksAfterHide }));
  check('P7 a trigger on a checkbox toggles it on release, exactly once (not on the press)', r.cb && r.cb_early === false && r.cb_pending && r.cb_flip === true && r.cb_clicks === 1,
    JSON.stringify({ cb: r.cb, early: r.cb_early, pending: r.cb_pending, flip: r.cb_flip, clicks: r.cb_clicks }));
  check('P8 a drag that starts on a checkbox scrolls and never toggles it', r.cb && r.cb_dragging && r.cb_scrolled >= 40 && r.cb_dragFlip === false && r.cb_dragClicks === 0,
    JSON.stringify({ dragging: r.cb_dragging, scrolled: r.cb_scrolled, flipped: r.cb_dragFlip, clicks: r.cb_dragClicks }));
  check('P9 content moving under a held press cancels the click (the release lands on what was pressed, or nothing)', r.cb_moved?.pressed && r.cb_moved.clicks === 0 && !r.cb_moved.flipped, JSON.stringify(r.cb_moved));
  check('P10 rounded corners: the corner texel is clear and the material cuts it out (not black)', r.corner?.a === 0 && r.corner?.test > 0, JSON.stringify(r.corner));

  // ── L: going limp in the headset, mid-jump. The limp body is the ragdoll's: hung from the headset, your own floor sank
  // with its root to ~0.9 m under the ground, and everyone else saw it lie in the air or in the floor
  const l = await ev(async () => {
    const [B, K, X, M, J, { THREE }, { heightAt }] = await Promise.all(['player/local-body', 'player/controller', 'xr/xr', 'player/my-body', 'xr/xr-body', 'core', 'terrain'].map((m) => import(`./lib/${m}.js`)));
    await globalThis.__byFrame(() => !!M.getMe()?.vrm, 30000);
    const me = M.getMe(), v = new THREE.Vector3(), p = K.myState.pos, ground = heightAt(p.x, p.z);
    const key = (t) => dispatchEvent(new KeyboardEvent(t, { code: 'Space', key: ' ', bubbles: true }));
    key('keydown'); await globalThis.__byFrame(() => p.y > ground + 0.1); key('keyup');
    const from = p.y - ground; B.goLimp();
    let rig = Infinity; const hipsAt = () => me.vrm.humanoid.getRawBoneNode('hips').getWorldPosition(v).y - ground;
    const lying = await globalThis.__byFrame(() => { rig = Math.min(rig, X.xrRig().position.y - ground); return X.xrRig().position.y - ground < 0.05 && hipsAt() < 0.3; }, 30000), hips = hipsAt();   // down, not settled: that takes many slow frames
    const out = { from, lying, rig, hips, offset: me.vrm.scene.position.length(), scale: me.bodyScale(), wire: J.xrWire() };
    B.getUp(); let up = 0; const t0 = globalThis.__perf.frameNo; await globalThis.__byFrame(() => { up = Math.max(up, p.y - ground); return globalThis.__perf.frameNo > t0 + 8; });
    return { ...out, up, wireAfter: !!J.xrWire() };
  }, undefined, 120000);
  console.log('  · limp', JSON.stringify(l));
  check('L1 limp mid-jump in a headset: your own floor comes down to the ground and never under it', l.from > 0.05 && l.rig > -0.02 && l.rig < 0.05, JSON.stringify(l));
  check('L2 …the body lies on the ground, off the headset, at the size and place everyone else draws it, with no head or hands sent for it', l.lying && l.hips > 0 && l.offset === 0 && l.scale === 1 && l.wire === null, JSON.stringify(l));
  check('L3 …and getting up leaves you standing, not thrown up by what was left of the jump; the headset has the body again', l.up < 0.05 && l.wireAfter, JSON.stringify(l));

  // ── R, over the session: the frames it ran, the errors it printed, the state it left ──
  const st = await ev(async (n) => {
    await globalThis.__byFrame(() => window.__probe.sessionFrames >= n, 60000);
    const { renderer } = await import('./lib/core.js');
    const base = renderer.xr._glBaseLayer;
    return { appFrames: (globalThis.__perf?.frameNo ?? NaN) - window.__probe.frameAtStart, grants: window.__probe.grants, frames: window.__probe.sessionFrames, presenting: renderer.xr.isPresenting, xrEnabled: renderer.xr.enabled,
      autoClear: renderer.autoClear, fixInstalled: !!globalThis.__xrNullFb?.installed, xrDraws: window.__probe.xrDraws, baseFb: base ? String(base.framebuffer) : 'no base layer' };
  }, FRAMES, 90000);
  console.log(`  · after ${st.frames} session frames: ${JSON.stringify(st)}`);
  check(`R3 entered: one session granted, at least ${FRAMES} session frames ticked`, st.grants === 1 && st.frames >= FRAMES, `grants=${st.grants} frames=${st.frames}`);
  check('R4 gated: the session\'s null layer framebuffer installed the fix', st.fixInstalled && st.baseFb === 'null', `installed=${st.fixInstalled} baseFb=${st.baseFb}`);
  check('R5 errors: zero `frame …` render reports during the session', frameErrs.length - deskErrs === 0, frameErrs.slice(deskErrs, deskErrs + 2).join(' | '));
  check('R6 state: the renderer is still presenting with XR on and autoClear restored', st.presenting && st.xrEnabled && st.autoClear, JSON.stringify({ presenting: st.presenting, xrEnabled: st.xrEnabled, autoClear: st.autoClear }));
  check('R7 eyes: at least as many XR-target draws as app frames in the session', st.appFrames > 0 && st.xrDraws >= st.appFrames, `${st.xrDraws} XR-target draws over ${st.appFrames} app frames (${st.frames} session callbacks)`);

  // ── E: a world's glow in the eyes (render/vr-glow.js; ?xrglow=1 stands in for a PC's card and a held frame rate). Two
  // white-hot balls: one the left eye alone sees (three's layer 1) hard against the seam between the eyes, one the right
  // eye alone sees (layer 2) far from it. The world is held and each frame read back in the task that drew it
  const e = await ev(async () => {
    window.__iwerDevice.stereoEnabled = true;
    const { THREE, renderer, camera } = await import('./lib/core.js'), post = await import('./lib/render/post.js'), R = await import('./lib/render/render.js'), pm = await import('./lib/render/ui-tonemap-bypass.js'), TSL = await import('three/tsl');
    R.setXRCurtain(false);
    await globalThis.__byFrame(() => (renderer.xr.getCamera().cameras[1]?.viewport?.z ?? 0) > 0, 30000);
    R.setWorldHold(true);
    const xc = renderer.xr.getCamera(), S = new THREE.Scene(); S.background = new THREE.Color().setRGB(0.02, 0.02, 0.02, THREE.LinearSRGBColorSpace);
    const hot = (layer, eye, x, y) => { const m = new THREE.Mesh(new THREE.SphereGeometry(0.12, 24, 12), new THREE.MeshBasicNodeMaterial()); m.material.colorNode = TSL.vec3(12); m.layers.set(layer); m.frustumCulled = false;
      m.position.set(x, y, 0.5).unproject(xc.cameras[eye]); const at = new THREE.Vector3().setFromMatrixPosition(xc.cameras[eye].matrixWorld); m.position.sub(at).normalize().multiplyScalar(2).add(at); S.add(m); return m; };
    hot(1, 0, 0.97, 0); hot(2, 1, 0.3, 0.5);
    // a panel, white as authored, seen by both: it must not glow, nor be glowed over
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.5), new THREE.MeshBasicNodeMaterial()); pm.markPanel(panel.material, TSL.vec3(1), TSL.float(1)); panel.frustumCulled = false; panel.position.set(0, -0.4, -1.5).applyMatrix4(xc.matrixWorld); panel.quaternion.setFromRotationMatrix(xc.matrixWorld); S.add(panel);
    const cv = renderer.domElement, W = cv.width, H = cv.height, c2 = document.createElement('canvas'); c2.width = W; c2.height = H; const g2 = c2.getContext('2d', { willReadFrequently: true });
    const frame = (e) => { post.setGlow(e); renderer.toneMappingExposure = 1; renderer.xr.updateCamera(camera); const d = post.postPass(renderer, S, camera); if (d) d(); else renderer.render(S, camera); g2.drawImage(cv, 0, 0); return { px: g2.getImageData(0, 0, W, H).data, eyes: post.postDebug().eyes }; };
    const ON = { glowEnabled: true, glowIntensity: 2, glowBlendMode: 'additive', glowStrength: 1.3 };
    // drawn inside a session frame, where the eye framebuffer is bound
    const inFrame = (f) => new Promise((ok, no) => renderer.xr.getSession().requestAnimationFrame(() => { try { ok(f()); } catch (x) { no(x); } }));
    let glow; const late = performance.now() + 90000; while (!((glow = await inFrame(() => frame(ON))).eyes.drawn > 2) && performance.now() < late);   // as long as its shaders take, not a count of frames
    const plain = await inFrame(() => frame(null));
    // the most any channel moved between the two frames, over columns [x0, x1) of rows [y0, y1), as shares of the picture
    const moved = (x0, x1, y0 = 0, y1 = 1) => { let m = 0; for (let y = Math.floor(y0 * H); y < y1 * H; y++) for (let x = Math.floor(x0 * W); x < x1 * W; x++) for (let k = 0; k < 3; k++) m = Math.max(m, Math.abs(glow.px[(y * W + x) * 4 + k] - plain.px[(y * W + x) * 4 + k])); return m; };
    const p = panel.position.clone().project(xc.cameras[0]), px = (p.x + 1) / 4, py = (1 - p.y) / 2, near = [(px * W) | 0, (py * H) | 0], at = (a) => [0, 1, 2].map((k) => a[(near[1] * W + near[0]) * 4 + k]);
    R.setWorldHold(false); S.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
    return { eyes: glow.eyes, W, H, leftOfSeam: moved(0.4, 0.5, 0.4, 0.6), rightOfSeam: moved(0.5, 0.56, 0.4, 0.75), rightBall: moved(0.75, 0.95, 0.1, 0.4), panel: [at(plain.px), at(glow.px)] };
  }, undefined, 120000);
  console.log('  · eyes', JSON.stringify(e));
  check('E1 a PC headset draws the world\'s glow, in each eye', e.eyes.why === null && e.leftOfSeam > 20 && e.rightBall > 20, JSON.stringify(e));
  check('E2 a glow at the edge of one eye\'s view never crosses into the other eye', e.leftOfSeam > 20 && e.rightOfSeam <= 2, JSON.stringify({ left: e.leftOfSeam, right: e.rightOfSeam }));
  check('E3 a panel keeps its colour under glow', JSON.stringify(e.panel[0]) === JSON.stringify(e.panel[1]) && e.panel[0][0] >= 250, JSON.stringify(e.panel));

  // ── X: Settings › VR › resolution reaches the session layer (was xr-res-probe). Last: opening the VR tab adds dropdowns D would find ──
  const x = await ev(async () => {
    const xr = globalThis.EW.renderer.xr;
    document.querySelector('#sec-vr-tab')?.click();
    const pick = () => [...document.querySelectorAll('#sec-vr select')].find((s) => [...s.options].some((o) => /(?:headset asks|runtime default)/i.test(o.textContent)));
    const sel = await globalThis.__byFrame(pick, 10000);
    return { row: sel ? { opts: [...sel.options].map((o) => o.value), value: sel.value } : null, scale: xr.getFramebufferScaleFactor(), asked: window.__layerAsk };
  });
  console.log('  · resolution', JSON.stringify(x));
  check('X1 the VR settings row offers auto / 85 / 70 / 50, in that order, and shows the stored 70', JSON.stringify(x.row?.opts) === '["auto","85","70","50"]' && x.row.value === '70', JSON.stringify(x.row));
  check('X3 three asks for 0.7, and the one session layer is asked for 0.7 (IWER then ignores it: a headset\'s [xr] enter line prints target=WxH)',
    x.scale === 0.7 && x.asked?.length === 1 && x.asked[0][1] === 0.7, JSON.stringify({ scale: x.scale, asked: x.asked }));
  check('no page errors', pageErrs.length === 0, pageErrs.slice(0, 3).join(' | '));
} catch (e) { check('probe ran', false, e.message); }
finally { try { await browser.close(); } catch {} try { await world.close(); } catch {} }
done();
