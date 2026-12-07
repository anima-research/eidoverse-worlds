// test/protocol/batch2-probe.ts — batch 2 in a real browser: one headless Chromium against a scratch sequencer (test/harness/harness.ts
// scratchBench), one stage per visible component, plus the privacy proof for media links. Run it under the house guards
// (test:protocol's `client-b2` suite does: flock on the headless lock, perf-guard).
//
//   PRIV  an untrusted link (a picture's and a sound's) is NEVER requested by a viewer who hasn't opted in: every https
//         request the page makes is caught at the network layer (CDP Fetch: paused, recorded, failed: nothing leaves the
//         machine; MAT's own host is answered with a pixel, unrecorded) and none names the untrusted host; no audio element exists for it. The same detector sees the request
//         for a trusted host's link (so it would have seen one), and for the untrusted link once the viewer opts in
//         (Settings › 🛡 safety): that's the gate's own mutant, run live.
//   MAT   a material's link worn while the viewer allowed untrusted links comes off when they turn it off (material.js)
//   PIC   a picture with no part is a quad of its own: its aspect is the image's (a 2:1 moon), width as written
//   SND   a store sound: the limiter is in the graph; silent past its radius (gain exactly 0), heard inside; of 35 sounds in
//         reach, 32 are heard (the voice cap)
//   TXT   a sign: drawn (flat = two planes, readable from behind; yaw = one plane that turns to face you)
//   LA    look-at @viewer: the thing turns to face the camera
//   STO   a story's card is in the Inspector (Inspect shows it)
//   HIS   History's "biggest contributors" view (Credits) shows who made it
// @ts-nocheck
import fs from "node:fs";
import path from "node:path";
import { scratchBench, mkCheck, sleep } from "../harness/harness.ts";
import { readLog, fold } from "../../shared/protocol/fold.js";

const ENGINE = path.resolve(import.meta.dir, "../..");
const ME = "b2bot", WORLD = "b2";
process.env.TRUST_NAMES = "1";
let worldsDir = "";
import { pagedEval } from "../harness/idalias.ts";
import { pageWaiter, tryUntil } from "../gate/wait.ts";
// R 10-17: the page names what it makes with placeholders (test/harness/idalias.ts pageIds); quoted names in page code are ids
const NAMES = ["linkpic", "linkradio", "hostradio", "moon", "easel", "radio", "sign", "post", "statue", "kiosk", "telly", ...Array.from({ length: 10 }, (_, i) => `loop${i}`)];
const { cdp, cws, evalJson: evalRaw, cleanup, die, BASE } = await scratchBench("batch2", {
  prepare: (scratch) => {
    worldsDir = path.join(scratch, "worlds"); fs.mkdirSync(worldsDir, { recursive: true });
    const r = Bun.spawnSync(["bun", "tools/world.ts", "found", WORLD, "--owner", ME, "--title", "batch 2 probe"], { cwd: ENGINE, env: { ...process.env, WORLDS_DIR: worldsDir, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } });
    if (r.exitCode !== 0) throw new Error("founding failed: " + r.stderr.toString());
  },
});
const evalJson = pagedEval(evalRaw, NAMES);
const { check: check0, tally } = mkCheck();
const check = (name: string, ok: any, detail?: any) => check0(name, !!ok, detail === undefined ? "" : typeof detail === "string" ? detail.slice(0, 600) : (JSON.stringify(detail) ?? "").slice(0, 600));
const disk = () => fold(readLog(fs.readFileSync(path.join(worldsDir, WORLD, "world.jsonl"))));
const waitFor = pageWaiter(evalJson);
const page = (js: string) => evalJson(`(async () => { ${js} })()`);
const req = (verb: string, args: any) => page(`const m = await import('/lib/net.js'); return await m.sendRequest('${verb}', ${JSON.stringify(args)});`);

// every https request the page makes: caught before it leaves (CDP Fetch), recorded, failed (MATHOST's: answered, not recorded)
const MATHOST = "untrusted-b2mat.example.net", PNG1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const outside: string[] = [], sentWith: { u: string; r: string | null; origin: string | null }[] = [];   // each outside request, with the Referer and Origin it carried (null: none)
// a library GLB the page fetches (PIC2: the easel's model) is paused too, and held while `holdGlb`, so a picture set
// while it is on its way reaches pictures.js before the model spawns, however fast the GLB would have landed; otherwise let go
let holdGlb = false; const heldGlb: string[] = [];
const releaseGlb = () => { holdGlb = false; for (const requestId of heldGlb.splice(0)) cdp.send("Fetch.continueRequest", { requestId }).catch(() => {}); };
cws.addEventListener("message", (ev) => { const m = JSON.parse(String(ev.data));
  if (m.method === "Fetch.requestPaused" && /\/library\/.*\.glb(?:$|\?)/.test(m.params.request.url)) {
    if (holdGlb) heldGlb.push(m.params.requestId); else cdp.send("Fetch.continueRequest", { requestId: m.params.requestId }).catch(() => {}); return; }
  if (m.method === "Fetch.requestPaused" && new URL(m.params.request.url).hostname === MATHOST) {   // MAT's link: answered here with a 1 px image, never sent
    cdp.send("Fetch.fulfillRequest", { requestId: m.params.requestId, responseCode: 200, body: PNG1, responseHeaders: [{ name: "Content-Type", value: "image/png" }, { name: "Access-Control-Allow-Origin", value: "*" }] }).catch(() => {}); return; }
  if (m.method === "Fetch.requestPaused") { outside.push(m.params.request.url);
    const hs = m.params.request.headers ?? {}; const hv = (name: string) => { const k = Object.keys(hs).find((h) => h.toLowerCase() === name); return k ? hs[k] : null; };
    sentWith.push({ u: m.params.request.url, r: hv("referer"), origin: hv("origin") }); cdp.send("Fetch.failRequest", { requestId: m.params.requestId, errorReason: "BlockedByClient" }).catch(() => {}); } });
await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "https://*" }, { urlPattern: "*/library/*.glb*" }] });
const UNTRUSTED = "untrusted-b2probe.example.net", TRUSTED = "b2probe.vrcdn.live";
const sawHost = (h: string) => outside.some((u) => { try { return new URL(u).hostname === h; } catch { return false; } });

let paced = 0; const unwritten: any[] = [];   // write()'s record, read by W1 after the try
try {
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: `window.__errs = []; addEventListener('error', (e) => __errs.push('error: ' + e.message)); try { localStorage.removeItem('eido.allowUntrustedLinks'); } catch {}` });
  await cdp.send("Page.navigate", { url: `${BASE}/?name=${ME}&world=${WORLD}` });
  let secs = 0; for (let i = 0; i < 160 && secs < 4; i++) { secs = (await evalJson(`document.querySelectorAll('.sec').length`).catch(() => 0)) ?? 0; if (secs < 4) await sleep(500); }
  check("boot: the client comes up", secs >= 4, `${secs} sections`);
  if (secs < 4) await die(1, "the page never booted");
  await evalJson(`(() => { const s = document.querySelector('#splash'); if (s) s.style.pointerEvents = 'none'; return true; })()`);
  check("B1 world", await waitFor(`import('/lib/net.js').then((m) => m.replicaActive())`));
  // the media modules are loaded by the page (main.js imports them): wait for them to answer
  await waitFor(`Promise.all([import('/lib/realize/sounds.js'), import('/lib/realize/pictures.js'), import('/lib/realize/texts.js'), import('/lib/realize/lookats.js')]).then(() => true)`);
  // every write's reply is read: a `rate` refusal is waited out and sent again, and anything else that isn't ok is kept
  // for W1, so no write is lost unseen (Windows CI #363: `post`'s create, the one after the 34 loops, was refused unread
  // and TXT2 found no sign). `rate` comes from the busy meter (server/requestwire.ts: 3 s of the authority's time per
  // connection per 10 s, which a loaded host spends sooner) or the authority's own act rate (authority/gate.js); both
  // refuse before anything is written, so only `rate` is sent again. An evaluate that threw, or a reply with no refusal
  // in it, may have landed (a create sent twice would mint a second entity), so those go to W1 too
  const write = async (verb: string, args: any) => {
    let lastRate = "";   // three limits answer `rate` (the busy meter, the authority's act and byte rates, the message rate): W1 names which
    const out = await tryUntil(`${verb} ${args.id} gets past the rate limits`, async () => { let r; try { r = await req(verb, args); } catch (e) { return { threw: String(e).slice(0, 200) }; }
      if (r?.refused?.code === "rate") { paced++; lastRate = r.refused.reason ?? "no reason given"; return null; } return { r }; }, { ms: 12_000, step: 1000 });
    const r = out?.r;
    if (!r?.ok) unwritten.push({ verb, id: args.id, refused: !out ? `still rate-refused at the deadline: ${lastRate}` : out.threw ? `the evaluate threw (it may have landed): ${out.threw}`
      : r?.refused ?? `a reply with no refusal in it (it may have landed): ${JSON.stringify(r) ?? String(r)}` });
    return r;
  };
  const empty = (id: string, pos: number[], components: any = {}) => write("create", { id, components: { transform: { pos }, ...components } });

  // ---- PRIV: an untrusted link is never fetched for a viewer who hasn't opted in ----
  check("PRIV0 the viewer hasn't opted in (the default)", (await page(`return (await import('/lib/mediaprefs.js')).allowUntrusted();`)) === false);
  const n0 = outside.length;
  const p1 = await empty("linkpic", [2, 0, -4], { picture: { src: `https://${UNTRUSTED}/party.png`, description: "a poster from elsewhere" } });
  const s1 = await empty("linkradio", [-2, 0, -4], { sound: { src: `https://${UNTRUSTED}/party.mp3`, description: "music from elsewhere" } });
  check("PRIV1 the authority takes both links (said: only viewers who opted in)", p1?.ok && s1?.ok && JSON.stringify([p1, s1]).includes("opted-in"), [p1?.notes, s1?.notes]);
  await waitFor(`import('/lib/world.js').then((m) => m.entities.has('linkpic') && m.entities.has('linkradio'))`);
  await sleep(2500);   // time enough for any fetch, preload or decode to have been attempted
  const st1 = await page(`const s = await import('/lib/realize/sounds.js'), p = await import('/lib/realize/pictures.js');
    return { audio: s._playing.has('linkradio'), sb: s._blocked.get('linkradio') ?? null, pb: p._blocked.get('linkpic') ?? null, plate: !!p._hung.get('linkpic')?.quad,
      els: [...document.querySelectorAll('audio,img')].filter((e) => String(e.src).includes('${UNTRUSTED}')).length };`);
  check("PRIV2 …and this browser never contacts the untrusted host: 0 requests, no audio element, both marked blocked (the picture shows its empty plate)",
    !sawHost(UNTRUSTED) && !st1.audio && st1.sb === "untrusted" && st1.pb === "untrusted" && st1.plate && st1.els === 0, { since: outside.slice(n0), st1 });
  const s2 = await empty("hostradio", [0, 0, -6], { sound: { src: `https://${TRUSTED}/live/party.mp3` } });
  check("PRIV3 control: a trusted host's link IS requested (the detector would have seen one)", s2?.ok && await waitFor(`Promise.resolve(true)`) && await (async () => { for (let i = 0; i < 40 && !sawHost(TRUSTED); i++) await sleep(100); return sawHost(TRUSTED); })(), outside.slice(n0));
  await evalJson(`(() => { document.querySelector('#sec-safety-tab')?.click(); return true; })()`);   // the row itself, not the pref's setter (videopanel.js 🛡 safety)
  const clicked = await waitFor(`(() => { const cb = document.querySelector('#sec-safety input[type=checkbox]'); if (!cb || cb.checked) return false; cb.click(); return true; })()`, 4000);
  const pref = await page(`return (await import('/lib/mediaprefs.js')).allowUntrusted();`);
  const both = () => [".png", ".mp3"].every((x) => outside.some((u) => u.includes(UNTRUSTED) && u.endsWith(x)));
  for (let i = 0; i < 50 && !both(); i++) await sleep(100);   // both links, so PRIV4b's control isn't a race
  check("PRIV4 the viewer opts in (Settings › 🛡 safety's row, clicked): the pref is on and now the same links are requested (the gate, removed live, is seen)", clicked && pref === true && sawHost(UNTRUSTED), { clicked, pref, seen: outside.filter((u) => u.includes(UNTRUSTED)) });
  { const sent = sentWith.filter(({ u }) => u.includes(UNTRUSTED) || u.includes(TRUSTED));   // Origin is recorded, not judged: a CORS fetch names the page's origin (sounds.js §9)
    check("PRIV4b …and no link, a sound's or a picture's, is sent with a Referer (sounds.js §9; a CORS fetch's Origin, the page's origin, is recorded beside it)",
      // its positive control is both untrusted links seen, the picture's and the sound's (house 6340433633: the trusted MP3
      // alone met it, so it could pass with no picture request seen)
      sent.some(({ u }) => u.includes(UNTRUSTED) && u.endsWith(".png")) && sent.some(({ u }) => u.includes(UNTRUSTED) && u.endsWith(".mp3")) && sent.every(({ r }) => r === null), sent); }
  const unclicked = await waitFor(`(() => { const cb = document.querySelector('#sec-safety input[type=checkbox]'); if (!cb || !cb.checked) return false; cb.click(); return true; })()`, 4000);   // the row again (PRIV4 clicked it on; the setter alone leaves the drawn row checked)
  check("PRIV5 …and opting out again (the row, clicked off) tears the link's audio down", unclicked && await waitFor(`import('/lib/realize/sounds.js').then((s) => !s._playing.has('linkradio') && s._blocked.get('linkradio') === 'untrusted')`));
  await evalJson(`(() => { document.querySelector('#sec-safety-tab')?.click(); return true; })()`);
  check("PRIV6 the setting is a row in Settings › 🛡 safety (off)", await waitFor(`(() => { const b = document.querySelector('#sec-safety'); const cb = b?.querySelector('input[type=checkbox]'); return !!cb && !cb.checked && /Allow untrusted links/.test(b.textContent); })()`, 4000),
    await evalJson(`({ tab: document.querySelector('#sec-safety-tab')?.title ?? null, body: (document.querySelector('#sec-safety')?.textContent ?? '').slice(0, 120) })`));

  // ---- MAT: a material worn from an untrusted link comes off when the viewer stops allowing them ----
  await page(`(await import('/lib/mediaprefs.js')).setAllowUntrusted(true); return true;`);
  await empty("telly", [0, 0, -8]);
  await waitFor(`import('/lib/world.js').then((m) => m.entities.has('telly'))`);
  await page(`const c = await import('/lib/core.js'), w = await import('/lib/world.js'); const mesh = new c.THREE.Mesh(new c.THREE.PlaneGeometry(1, 1), new c.THREE.MeshStandardMaterial());
    mesh.name = 'screen'; w.entities.get('telly').add(mesh); window.__screen = { mesh, original: mesh.material }; return true;`);
  await write("set", { id: "telly", component: "material", value: { node: "screen", texture: `https://${MATHOST}/screen.png` } });
  const wornNow = `import('/lib/realize/material.js').then((m) => ({ worn: m._worn.has('telly'), own: window.__screen.mesh.material === window.__screen.original, map: !!window.__screen.mesh.material.map }))`;
  check("MAT1 (setup) with untrusted links allowed, a material on a link is worn: the node's mesh wears a textured clone", await waitFor(`${wornNow}.then((s) => s.worn && !s.own && s.map)`, 8000), await evalJson(wornNow));
  await page(`(await import('/lib/mediaprefs.js')).setAllowUntrusted(false); return true;`);
  check("MAT2 …turning untrusted links off takes it off: nothing worn, the mesh's own material back", await waitFor(`${wornNow}.then((s) => !s.worn && s.own)`, 4000), await evalJson(wornNow));

  // ---- PIC: a quad of its own, the image's aspect ----
  await empty("moon", [0, 1, -3], { picture: { src: "eidoverse/assets/sky/moon_color_1k.jpg", width: 2, description: "the moon" } });
  check("PIC1 a picture with no part is a quad 2 m wide, as tall as the image's aspect (a 2:1 moon: 1 m)", await waitFor(`import('/lib/realize/pictures.js').then((p) => { const h = p._hung.get('moon'); if (!h?.quad || !h.aspect) return false;
      const g = h.quad.children[0].geometry.parameters; return Math.abs(g.width - 2) < 1e-6 && Math.abs(g.height - 1) < 0.01 && h.quad.children.length === 2; })`, 12000),
    await page(`const p = await import('/lib/realize/pictures.js'); const h = p._hung.get('moon'); return h ? { aspect: h.aspect, kids: h.quad?.children.length, g: h.quad?.children[0]?.geometry.parameters } : null;`));
  // a picture on a model whose GLB is still on its way (ported from picture-probe, 12-06): the model is created with its
  // GLB held back, the picture set after, so the comp reaches pictures.js before the spawn and hangs through `pending`;
  // the spawn then replays the thing's bag (models.js emitCompBag: a create's own comps, and a late joiner's, reach the
  // realizers only that way); `lit: "self"` is unlit; taking it down takes the quad
  // every picture comp and spawn is recorded with its id: the easel's id is minted by the create, and is read after it
  await page(`const { bus } = await import('/lib/base.js'); const g = globalThis; g.__picOrder = [];
    bus.on('comp', ({ id, type }) => { if (type === 'picture') g.__picOrder.push(['comp', id]); });
    bus.on('entity', ({ id, kind }) => { if (kind === 'spawn') g.__picOrder.push(['spawn', id]); }); return true;`);
  holdGlb = true;
  await empty("easel", [1.5, 0, -3], { model: "eidoverse/assets/models/corner_mug.glb" });
  const glbHeld = await tryUntil("the easel's GLB is requested, and held", () => heldGlb.length || null, { ms: 10000 });
  await write("set", { id: "easel", component: "picture", value: { src: "eidoverse/assets/sky/moon_color_1k.jpg", width: 1, lit: "self", description: "the moon, self-lit" } });
  const picOf = (id: string) => `const { entities } = await import('/lib/world.js'), p = await import('/lib/realize/pictures.js'); const root = entities.get('${id}'), h = p._hung.get('${id}');
    let mat = null, quads = 0; h?.quad?.traverse((o) => { if (o.isMesh && !mat) mat = o.material; }); root?.traverse((o) => { if (o.userData?.pictureQuad) quads++; });
    return { model: !!root?.userData?.lib, hung: !!h, quads, mapW: mat?.map?.image?.width ?? 0, type: mat?.type ?? null, white: mat?.color ? mat.color.getHex() === 0xffffff : null, order: globalThis.__picOrder.filter(([, x]) => x === '${id}').map(([e]) => e) };`;
  // the comp is seen while the model is still held back, then the model is let through
  // …and waits in pictures.js's pending, nothing hung yet (the pending path, read while the model is still held)
  const early = await tryUntil("the easel's picture comp reaches the page while its model is held", () => page(`const p = await import('/lib/realize/pictures.js');
    const order = globalThis.__picOrder.filter(([, x]) => x === 'easel').map(([e]) => e).join();
    return order === 'comp' ? { order, pending: p._pending.has('easel'), hung: p._hung.has('easel') } : null;`).then((o) => (o && heldGlb.length > 0 ? o : null)), { ms: 10000 }) ?? null;
  releaseGlb();
  const easel = await tryUntil("the easel's picture hangs on its model, its image decoded", async () => { const s = await page(picOf("easel")); return s?.model && s.hung && s.mapW > 0 ? s : null; }, { ms: 20000 }) ?? await page(picOf("easel"));
  check("PIC2 a picture set while its model is on its way hangs once the GLB lands (the comp came first: the pending path), one quad carrying the image", early?.pending === true && early.hung === false && easel?.model && easel.quads === 1 && easel.mapW > 0 && easel.order?.[0] === "comp" && easel.order.indexOf("spawn") > 0, { glbHeld: glbHeld ?? 0, early, ...easel });
  check("PIC3 …and the spawn replays the thing's bag: its picture is announced again after the spawn (emitCompBag, a late joiner's only path)", easel?.order?.lastIndexOf("comp") > easel?.order?.indexOf("spawn"), easel?.order);
  const moonMat = await page(`const p = await import('/lib/realize/pictures.js'); let m = null; p._hung.get('moon')?.quad?.traverse((o) => { if (o.isMesh && !m) m = o.material; }); return m?.type ?? null;`);
  check("PIC4 lit: \"self\" draws it unlit, base colour white (a basic material; the moon, lit by the world, is not)", easel?.type === "MeshBasicMaterial" && easel.white === true && moonMat === "MeshStandardMaterial", { easel: easel?.type, white: easel?.white, moon: moonMat });
  await write("delete", { id: "easel", component: "picture" });
  const down = await tryUntil("the easel's picture is taken down", async () => { const s = await page(picOf("easel")); return s && !s.hung && s.quads === 0 ? s : null; }, { ms: 10000 }) ?? await page(picOf("easel"));
  check("PIC5 taking it down removes the quad from the thing", !down?.hung && down?.quads === 0 && down?.model, down);

  // ---- SND: the limiter, silent at radius, 32 voices (R 10-28, 55435d86d) ----
  await empty("radio", [0, 0, 40], { sound: { src: "eidoverse/assets/audio/crow_caw_single.wav", radius: 12 } });
  await waitFor(`import('/lib/realize/sounds.js').then((s) => s._playing.has('radio'))`);
  const me = await page(`const c = await import('/lib/core.js'); const v = c.camera.getWorldPosition(new c.THREE.Vector3()); return [v.x, v.y, v.z];`);
  await sleep(400);
  const far = await page(`const s = await import('/lib/realize/sounds.js'); s.tickSounds(); return { g: s._playing.get('radio').gain.gain.value, limiter: !!s._limiter(), ratio: s._limiter()?.ratio.value };`);
  check("SND1 a store sound 40 m away with radius 12 is exactly silent (gain 0), and the limiter is in the graph", far.g === 0 && far.limiter && far.ratio === 20, { far, me });
  await write("set", { id: "radio", component: "transform", value: { pos: [me[0] + 1, 0, me[2]], q: [0, 0, 0, 1], scale: [1, 1, 1] } });
  check("SND2 …moved beside you, it's heard", await waitFor(`import('/lib/realize/sounds.js').then((s) => (s.tickSounds(), s._playing.get('radio').gain.gain.value > 0.1))`), await page(`const s = await import('/lib/realize/sounds.js'); return s._playing.get('radio')?.gain.gain.value;`));
  // the panner follows its thing (sounds.js tickSounds; sound-editor-test's G rows hold the rest of the graph, 12-06)
  const pan = await page(`const s = await import('/lib/realize/sounds.js'), w = await import('/lib/world.js'), c = await import('/lib/core.js'); s.tickSounds();
    const p = s._playing.get('radio')?.panner, v = w.entities.get('radio')?.getWorldPosition(new c.THREE.Vector3());
    return { p: p ? [p.positionX.value, p.positionY.value, p.positionZ.value] : null, e: v ? [v.x, v.y, v.z] : null };`);
  check("SND2b …and its panner stands where the thing now is, beside you (the tick follows the move)", !!pan?.p && !!pan?.e && pan.p.every((x: number, k: number) => Math.abs(x - pan.e[k]) < 0.05) && Math.abs(pan.e[0] - (me[0] + 1)) < 0.5, pan);
  for (let i = 0; i < 34; i++) await empty(`loop${i}`, [me[0] + 1 + i * 0.1, 0, me[2] + 1], { sound: { src: "eidoverse/assets/audio/crow_caw_single.wav", radius: 30 } });
  const refused = unwritten.filter((u) => /^loop/.test(u.id));
  let snd: any; const counted = `const s = await import('/lib/realize/sounds.js'); const w = await import('/lib/world.js'); const ids = ['radio', ...Array.from({ length: 34 }, (_, i) => __id('loop' + i))];
    const realized = ids.filter((id) => s._playing.has(id) && w.entities.get(id)).length; s.tickSounds();
    return { realized, heard: [...s._playing.values()].filter((h) => (h.gain ? h.gain.gain.value : h.el.volume) > 0).length };`;
  await tryUntil("35 sounds realized and 32 heard", async () => { snd = await page(counted); return snd?.realized === 35 && snd.heard === 32; });   // realized and counted, not one tick after the creates
  check("SND3 thirty-five sounds in reach: 32 are heard (the voice cap)", refused.length === 0 && snd?.realized === 35 && snd.heard === 32, { ...snd, paced, refused });

  // ---- TXT: signs ----
  await empty("sign", [3, 1.5, -3], { text: { text: "Welcome · ようこそ · مرحبا", size: 0.2 } });
  await empty("post", [-3, 1.5, -3], { text: { text: "this way", billboard: "yaw" } });
  check("TXT1 a flat sign is drawn: two planes (a front and a back), with its text laid out (a line or more)", await waitFor(`import('/lib/realize/texts.js').then((t) => { const s = t._signs.get('sign'); return !!s && s.group.children.length === 2 && s.lines >= 1 && s.w > 0; })`),
    await page(`const t = await import('/lib/realize/texts.js'); const s = t._signs.get('sign'); return s ? { kids: s.group.children.length, lines: s.lines, w: s.w, h: s.h } : null;`));
  check("TXT2 a yaw billboard is one plane, turned off its rest pose by the text tick", await waitFor(`import('/lib/realize/texts.js').then((t) => { const s = t._signs.get('post'); if (!s) return false; t.tickTexts(); return s.group.children.length === 1 && Math.abs(s.group.quaternion.y) > 0.01; })`),
    await page(`const t = await import('/lib/realize/texts.js'); const s = t._signs.get('post'); return s ? s.group.quaternion.toArray() : null;`) ?? { sign: null, unwritten: unwritten.filter((u) => u.id === "post") });

  // ---- LA: look-at the viewer ----
  await empty("statue", [4, 0, 0], { "look-at": { target: "@viewer", speed: 0 } });
  const la = await (async () => { for (let i = 0; i < 60; i++) { const r = await page(`const c = await import('/lib/core.js'), w = await import('/lib/world.js'), l = await import('/lib/realize/lookats.js'); l.tickLookAt();
      const o = w.entities.get('statue'); if (!o) return null; const p = o.getWorldPosition(new c.THREE.Vector3()), e = c.camera.getWorldPosition(new c.THREE.Vector3());
      const f = new c.THREE.Vector3(0, 0, 1).applyQuaternion(o.getWorldQuaternion(new c.THREE.Quaternion())); const to = e.sub(p); to.y = 0; to.normalize(); f.y = 0; f.normalize();
      return { dot: f.dot(to), live: l._lookats.size };`); if (r && r.dot > 0.99) return r; await sleep(100); } return null; })();
  check("LA1 look-at @viewer: its front turns to the camera", la && la.dot > 0.99, la);

  // ---- STO: a story on Inspect ----
  await empty("kiosk", [0, 0, -2], { story: { title: "The first marker tree", text: "Mica's fire — already burning when FC arrived.\n\nOne tree, renewing, not accumulating." } });
  await waitFor(`import('/lib/world.js').then((m) => m.entities.has('kiosk'))`);
  await evalJson(`import('/lib/edit/build.js').then((m) => (m.setBuildMode(true), true))`);
  await waitFor(`document.body.classList.contains('build-mode')`);
  await page(`(await import('/lib/scenegraph.js')).sceneSelect('kiosk'); return true;`);
  check("STO1 the Inspector shows its Story card, title and text", await waitFor(`(() => { const f = document.querySelector('[data-frame="inspector"]'); if (!f) return false; const vals = [...f.querySelectorAll('input,textarea')].map((x) => x.value); return vals.includes('The first marker tree') && vals.some((v) => v.includes('renewing')); })()`, 6000),
    await evalJson(`[...(document.querySelector('[data-frame="inspector"]')?.querySelectorAll('input,textarea') ?? [])].map((x) => x.value).slice(0, 12)`));

  // ---- HIS: Credits in History ----
  await page(`(await import('/lib/base.js')).bus.emit('edit-righttab', 'history'); return true;`);
  await waitFor(`!!document.querySelector('[data-frame="history"] select')`, 6000);
  await evalJson(`(() => { const s = [...document.querySelectorAll('[data-frame="history"] select')].find((x) => [...x.options].some((o) => o.value === 'top')); if (!s) return false; s.value = 'top'; s.dispatchEvent(new Event('change')); return true; })()`);
  check("HIS1 History › biggest contributors: who made it, in the Credits words", await waitFor(`/made it/.test(document.querySelector('[data-frame="history"]')?.textContent ?? '')`, 6000),
    await evalJson(`(document.querySelector('[data-frame="history"]')?.textContent ?? '').slice(0, 300)`));

  check("no page errors", !(await evalJson(`__errs.length`)), await evalJson(`__errs`));
} catch (e: any) { check("probe ran to the end", false, String(e?.stack ?? e).slice(0, 500)); }
// after the try: a write refused early can make a later step throw, and W1 still names it, every one (no 600-char cap)
check0("W1 every write the probe made was taken (a `rate` refusal waited out and sent again; anything else named here)", unwritten.length === 0,
  unwritten.length ? `${unwritten.length} not taken (paced ${paced}×): ${unwritten.map((u) => `${u.verb} ${u.id}: ${typeof u.refused === "string" ? u.refused : `${u.refused.code} (${u.refused.reason})${u.refused.mayHaveLanded ? ", may have landed" : ""}`}`).join("; ")}` : "");
console.log(`[batch2-probe] ${tally.passed} passed, ${tally.failed} failed`);
await cleanup(tally.failed ? 1 : 0);
process.exit(tally.failed ? 1 : 0);
