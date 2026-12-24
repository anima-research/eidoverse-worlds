// xr-confirm's page (the probe in test/client, the lab in test/labs): the real client in its own browser and its own owned world,
// IWER installed, and the helpers that drive its questions, bound to it.
import { launchBrowser, ownedWorld, iwerInit, visorShown, enterVR, exitVR } from './probe-harness.mjs';
import { until } from '../gate/wait.ts';

// one part's page, in its own world: the helpers below are bound to it
export async function askKit({ page: openPage = null } = {}) {
  const world = await ownedWorld({ owner: 'askprobe', env: { TRUST_NAMES: '1' } });   // the page owns staging: it may build, lock and close the door
  const own = openPage ? null : await launchBrowser({ viewport: { width: 320, height: 180 } });   // standalone lab gets its own GPU process; probe shares its browser
  const pg = await (openPage ?? own.page)();
  await iwerInit(pg, { cloud: 'off' });   // the sky guard: no cloud bake, whose shaders stall a software-rendered loop for minutes
  const errs = [], dialogs = [];
  pg.on('pageerror', (e) => errs.push(String(e)));
  // a native dialog in a headset is the bug: record it and dismiss it so the page doesn't hang on it
  pg.on('dialog', (d) => { dialogs.push(`${d.type()}: ${d.message().slice(0, 60)}`); d.dismiss().catch(() => {}); });
  const xrOn = () => pg.evaluate(async () => (await import('./lib/xr/xr-ask.js')).xrActive());
  // ---- the page's side: one helper object per page load (a reload starts it over) ----
  // __px.pull aims a laser at a DOM point inside quad `id` and pulls the trigger: the real pick → mousedown/up/click path.
  // __r holds what page-side promises settled to ('unsettled' until then), so the probe waits on them from here.
  const install = () => pg.evaluate(async () => {
    const dq = await import('./lib/xr/dom-quad.js'); const THREE = await import('three');
    const ask = await import('./lib/xr/xr-ask.js');
    // a hand ray aimed at DOM point `pt` (client coords of the offscreen frame) on quad `id`
    const ray = (id, pt) => {
      const mesh = dq.domQuadMesh(id), dom = dq.domQuadTexture(id).dom, fr = dom.getBoundingClientRect();
      const u = (pt.x - fr.left) / fr.width, v = (pt.y - fr.top) / fr.height;
      const { width: W, height: H } = mesh.geometry.parameters; mesh.updateMatrixWorld(true);
      const p = mesh.localToWorld(new THREE.Vector3((u - 0.5) * W, (0.5 - v) * H, 0));
      const q = new THREE.Quaternion(); mesh.getWorldQuaternion(q);
      const n = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
      return { matrixWorld: new THREE.Matrix4().compose(p.clone().addScaledVector(n, 0.5), q, new THREE.Vector3(1, 1, 1)) };
    };
    const pull = (id, el) => { const er = el.getBoundingClientRect(); return dq.domQuadsPick(ray(id, { x: er.left + er.width / 2, y: er.top + er.height / 2 }), true); };
    const btn = (id, re) => [...(dq.domQuadTexture(id)?.dom?.querySelectorAll('button') ?? [])].find((b) => re.test(b.textContent) && b.getBoundingClientRect().height > 0);
    const input = () => dq.domQuadTexture('ask')?.dom?.querySelector('input') ?? null;
    globalThis.__r ??= {};   // kept across a session start (S3 reads what entering VR did to a question asked before it)
    globalThis.__px = {
      dq, ask, ray, pull, btn, input,
      press: (re) => { const b = btn('ask', re); return b ? pull('ask', b) != null : false; },
      key: (k) => { const b = dq.domQuadTexture('keyboard')?.dom?.querySelector(`button[data-k="${k}"]`); return b ? pull('keyboard', b) != null : false; },
      // a page-side promise, recorded under `name` when it settles
      track: (name, p) => { globalThis.__r[name] = 'unsettled'; p.then((v) => { globalThis.__r[name] = v; }, (e) => { globalThis.__r[name] = `threw ${e}`; }); return true; },
      pose: () => { const m = dq.domQuadMesh('keyboard'); return m ? [...m.position.toArray(), ...m.quaternion.toArray()].map((x) => +x.toFixed(4)) : null; },
    };
    return true;
  });
  // a software-rendered XR loop can stall for minutes on a GPU-less host (a shader link): a wait that needs a frame drawn waits that out
  const S = (what, fn, arg, ms = 15000) => until(what, () => pg.evaluate(fn, arg), { ms });   // a page condition, polled
  // a key held down, as the OS sends it: its first keydown, then (repeat) more keydowns with no keyup between. No
  // nativeVirtualKeyCode, as cdp-pw's keyParams: macOS reads a Windows VK there as another key, and floods it
  const ENTER = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
  const enterDown = (repeat = false) => pg.cdp('Input.dispatchKeyEvent', { type: 'keyDown', ...ENTER, text: '\r', autoRepeat: repeat });
  const enterUp = () => pg.cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...ENTER });
  const ESC = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 };
  const escDown = (repeat = false) => pg.cdp('Input.dispatchKeyEvent', { type: 'keyDown', ...ESC, autoRepeat: repeat });
  const escUp = () => pg.cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...ESC });
  const SP = { key: ' ', code: 'Space', windowsVirtualKeyCode: 32 };
  const spDown = (repeat = false) => pg.cdp('Input.dispatchKeyEvent', { type: 'keyDown', ...SP, text: ' ', autoRepeat: repeat });
  const spUp = () => pg.cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...SP });
  const R = (name) => pg.evaluate((n) => globalThis.__r[n], name);                            // a tracked promise's value
  const settledR = (name, what) => S(what, (n) => globalThis.__r[n] !== 'unsettled' && globalThis.__r[n] !== undefined, name);
  const askTitle = () => pg.evaluate(() => globalThis.__px.ask.xrAskState()?.title ?? null);
  // …and drawn: a press in the frame that showed it doesn't count (xr-ask.js answer), as no person could have seen it yet
  const asked = (re, what) => S(what, (src) => { const st = globalThis.__px.ask.xrAskState(); return new RegExp(src, 'i').test(st?.title ?? '') && st.live !== false; }, re.source, 240000);
  // in the headset, with the quads mounted (on xr:domquads, after the session starts; each mesh is built when first shown)
  const inVR = async () => { if (!(await xrOn())) await enterVR(pg); await install(); await S('the ask and keyboard quads are mounted', () => ['ask', 'keyboard'].every((id) => globalThis.__px.dq.domQuadIds().includes(id))); };
  const outVR = async () => { if (await xrOn()) await exitVR(pg); };

  const stored = () => pg.evaluate(() => { try { return JSON.parse(localStorage.getItem('eido.audio.prefs') || '{}').sttConsent ?? null; } catch { return 'unreadable'; } });
  // never asked: the stored prefs cleared, as another tab of this world would (voice-consent.js reads them again); a
  // headset question a row left open is dismissed by leaving VR, as a person taking the headset off does
  const fresh = async () => {
    if (await pg.evaluate(() => !!globalThis.__px?.ask?.xrAskState())) await outVR();
    await pg.evaluate(() => { localStorage.removeItem('eido.audio.prefs'); dispatchEvent(new StorageEvent('storage', { key: 'eido.audio.prefs', newValue: null })); return true; });
  };
  const startConsent = () => pg.evaluate(async () => globalThis.__px.track('cr', (await import('./lib/audio/voice-consent.js')).ensureSttConsent()));
  // the XR framebuffer at its smallest: no row reads a pixel
  await pg.goto(`${world.origin}/?world=staging&name=askprobe&key=${world.key}&xr=1&xrres=0.2`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await visorShown(pg);
  await install();
  return { pg, dialogs, errs, install, S, ENTER, enterDown, enterUp, ESC, escDown, escUp, SP, spDown, spUp, R, settledR, askTitle, asked, inVR, outVR, stored, fresh, startConsent, close: async () => { try { await (own ? own.close() : pg.close()); } catch {} try { await world.close(); } catch {} } };
}
