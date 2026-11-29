// test/protocol/build-probe.ts — ship-list group B (10-07) in a real browser: one headless Chromium against a scratch
// sequencer (test/harness/harness.ts scratchBench), run under the house guards like client-check:
//   code/scripts/eido-probe.sh -C <worktree> -t 400 test/protocol/build-probe.ts      (a host's own guard script, outside this repo; test:protocol's `build-client` runs guarded when the host sets PROTOCOL_HEADLESS_LOCK and PROTOCOL_PERF_GUARD: test/gate/run.ts)
//   ST  a building edit lands on the SELECTED building (not the world's first), as ONE act with expect; Ctrl+Z (the
//       editor's one undo) puts it back; after someone else changes it, Ctrl+Z writes nothing over their work; the
//       Create panel has no second "undo building edit"
//   GH  placing a model: E turns it and . sizes it BEFORE the click (the status line says so), and the click
//       places it turned and sized, as ONE create (Q and , aren't driven)
//   SC  the Inspector's "Add Script…" makes a script: upload, then ONE act (script:<name> + its use reaction); another
//       person's use runs it (bob, a builder here); the Inspector lists it
// The writes go through the real edit code (structure_ui.js, build.js, scriptcard.js, edit/panels.js); gestures are
// driven at their seams (a mousedown on the canvas, synthetic keydowns, the card's own buttons), as client-check does.
// @ts-nocheck
import fs from "node:fs";
import path from "node:path";
import { scratchBench, mkCheck, sleep } from "../harness/harness.ts";
import { readLog, fold } from "../../shared/protocol/fold.js";
import { emptyStructure, drawRoom } from "../../shared/structure-edit.js";

const ENGINE = path.resolve(import.meta.dir, "../..");
const ME = "editbot", WORLD = "buildp";
process.env.TRUST_NAMES = "1";
const CRATE = "eidoverse/assets/models/crate_large_blue.glb";
let worldsDir = "";
import { inPage } from "../harness/idalias.ts";
import { pageWaiter } from "../gate/wait.ts";
import { helloOf } from "../../shared/protocol/hello.js";
// R 10-17: the page names what it makes with placeholders (test/harness/idalias.ts pageIds); NODE holds the minted ids
// once read back, so node-side checks and later page code use them
const NODE = new Map<string, string>(); const NAMES = ["house-a", "house-b"];
const { cdp, evalJson: evalRaw, cleanup, die, BASE } = await scratchBench("build", {
  prepare: (scratch) => {
    worldsDir = path.join(scratch, "worlds"); fs.mkdirSync(worldsDir, { recursive: true });
    const r = Bun.spawnSync(["bun", "tools/world.ts", "found", WORLD, "--owner", ME, "--title", "build probe"], { cwd: ENGINE, env: { ...process.env, WORLDS_DIR: worldsDir, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } });
    if (r.exitCode !== 0) throw new Error("founding failed: " + r.stderr.toString());
  },
});
const evalJson = (expr: string) => evalRaw(inPage(expr, NAMES, NODE));
const { check: check0, tally } = mkCheck();
const check = (name: string, ok: any, detail?: any) => check0(name, !!ok, detail === undefined ? "" : typeof detail === "string" ? detail.slice(0, 600) : (JSON.stringify(detail) ?? "").slice(0, 600));
const entries = () => readLog(fs.readFileSync(path.join(worldsDir, WORLD, "world.jsonl")));
const MY = () => entries().find((e: any) => e?.kind === "request" && e.verb === "create-world")?.actor;
const myActs = () => entries().map((e, seq) => ({ e, seq })).filter(({ e }) => e?.kind === "request" && e.actor === MY() && !e.body?.refused);
const disk = () => fold(entries());
const waitFor = pageWaiter(evalJson);
const waitDisk = async (pred: () => boolean, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (pred()) return true; } catch { /* mid-write */ } await sleep(100); } return false; };
const key = (code: string, mods: any = {}) => { const m = Object.entries(mods).map(([k, v]) => `${k}: ${v}`).join(", ");
  return evalJson(`dispatchEvent(new KeyboardEvent('keydown', { code: '${code}', key: '${code}', bubbles: true, ${m} })), dispatchEvent(new KeyboardEvent('keyup', { code: '${code}', key: '${code}', bubbles: true, ${m} })), true`); };
const page = (js: string) => evalJson(`(async () => { ${js} })()`);
const SX = 760, SY = 470;   // the viewport point every gesture aims at (client-check's place point: the ground in view)

try {
  const bob = new WebSocket(BASE.replace("http", "ws") + "/ws"); const replies = new Map(); let rn = 0; let BOB = "";
  bob.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); if (m.type === "reply") replies.get(m.id)?.(m.reply); if (m.type === "snapshot" && m.actor) BOB = m.actor; };
  await new Promise((r, j) => { bob.onopen = r; bob.onerror = j; });
  const bobReq = (verb: string, args: any) => new Promise<any>((res) => { const id = `b${++rn}`; replies.set(id, res); bob.send(JSON.stringify({ type: "request", id, verb, args })); setTimeout(() => res({ ok: false, refused: { code: "timeout" } }), 6000); });
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: `window.__errs = []; addEventListener('error', (e) => __errs.push('error: ' + e.message));
    window.__refused = []; window.__hints = [];
    import('/lib/base.js').then((m) => { m.bus.on('edit-refused', (e) => __refused.push(e)); m.bus.on('keyhint', (h) => __hints.push(h)); });` });
  await cdp.send("Page.navigate", { url: `${BASE}/?name=${ME}&world=${WORLD}` });
  let secs = 0; for (let i = 0; i < 160 && secs < 4; i++) { secs = (await evalJson(`document.querySelectorAll('.sec').length`).catch(() => 0)) ?? 0; if (secs < 4) await sleep(500); }
  check("boot: the client comes up", secs >= 4, `${secs} sections`);
  if (secs < 4) await die(1, "the page never booted");
  await evalJson(`(() => { const s = document.querySelector('#splash'); if (s) s.style.pointerEvents = 'none'; return true; })()`);
  await waitFor(`import('/lib/net.js').then((m) => m.replicaActive())`);
  bob.send(JSON.stringify({ type: "join", hello: helloOf(), world: WORLD, id: "bob", avatar: "", replica: true }));
  check("(setup) bob is in: his snapshot named him", await waitDisk(() => !!BOB, 8000), BOB);   // not a bare sleep: a slow join under load granted an empty id (bot #391 35)
  check("(setup) the owner makes bob a builder", (await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('set', { id: '@world', component: 'roles:${BOB}', value: { role: 'builder' } })).ok;`)) === true);
  await evalJson(`import('/lib/edit/build.js').then((m) => (m.setBuildMode(true), true))`);
  check("(setup) build mode opens", await waitFor(`document.body.classList.contains('build-mode')`));

  // ---- ST: buildings ----
  { // where the viewport point meets the floor plane of a building (y = its slab's top), then two buildings: A first (the
    // world's first building), B around that point so the click lands inside B's cell (1, 0)–(1, 1) edge at local (1.5, 1)
    const H = await page(`const { THREE, camera, canvas } = await import('/lib/core.js'); camera.updateMatrixWorld(); const r = canvas.getBoundingClientRect();
      const ray = new THREE.Raycaster(); ray.setFromCamera(new THREE.Vector2(((${SX} - r.left) / r.width) * 2 - 1, -((${SY} - r.top) / r.height) * 2 + 1), camera);
      const h = new THREE.Vector3(); return ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.1), h) ? [h.x, h.y, h.z] : null;`);
    const room = drawRoom(emptyStructure(), { x: 0, z: 0 }, { x: 2, z: 2 });
    const T = (p: number[]) => ({ pos: p, q: [0, 0, 0, 1], scale: [1, 1, 1] });
    const mk = (id: string, p: number[]) => page(`const m = await import('/lib/net.js'); return (await m.sendRequest('create', { id: '${id}', model: '${CRATE}', components: { transform: ${JSON.stringify(T(p))}, structure: ${JSON.stringify(room)} } })).ok;`);
    const okA = await mk("house-a", [H[0] - 14, 0, H[2]]), okB = await mk("house-b", [H[0] - 1.5, 0, H[2] - 1]);
    for (const n of NAMES) NODE.set(n, await evalJson(`'${n}'`));   // the ids the authority minted for them
    check("(setup) two buildings: house-a (the world's first) and house-b around the aim point", okA && okB && !!H, H);
    await waitFor(`import('/lib/world.js').then((m) => m.entities.has('house-b'))`);
    const A0 = JSON.stringify(disk().entities[NODE.get("house-a")].c.structure), B0 = JSON.stringify(disk().entities[NODE.get("house-b")].c.structure);
    // ST4/ST5 evidence: who I am, house-b's id and wall count now, and what the log says happened after a given seq
    const walls = () => { try { return disk().entities[NODE.get("house-b")].c.structure.levels[0].walls.length; } catch { return null; } };
    const logAfter = (seq: number) => entries().slice(seq + 1).map((e) => ({ kind: e?.kind, verb: e?.verb ?? e?.body?.verb, id: e?.body?.id ?? e?.body?.args?.id, refused: e?.body?.refused ?? undefined }));
    const ids = { me: ME, my: MY(), houseA: NODE.get("house-a"), houseB: NODE.get("house-b") };
    const w0 = walls();
    await page(`(await import('/lib/scenegraph.js')).sceneSelect('house-b'); const s = await import('/lib/edit/structure_ui.js'); s.setStructureMode(true); s.setTool('wall'); return true;`);
    check("ST0 the wall tool is armed in build mode", await waitFor(`import('/lib/edit/structure_ui.js').then((m) => m.currentTool() === 'wall' && m.isStructureMode())`),
      { ids, walls: w0, editor: await evalJson(`Promise.all([import('/lib/edit/structure_ui.js'), import('/lib/scenegraph.js')]).then(([s, g]) => ({ tool: s.currentTool(), mode: s.isStructureMode(), selected: g.sceneSelected?.() ?? null, build: document.body.classList.contains('build-mode') }))`).catch((e) => String(e)) });
    let n0 = myActs().length;
    const press = () => evalJson(`import('/lib/core.js').then((m) => (m.canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: ${SX}, clientY: ${SY} })), true))`);
    // a recompute of the wall tool's aim (its own functions, against B0), sampled just before and just after the click: the
    // camera may move between them, so a drift shows as drift; the requested value below is what decides
    const aimAt = () => evalJson(`(async () => { const B0 = ${B0}, [{ THREE, canvas, camera }, S, E] = await Promise.all([import('/lib/core.js'), import('/shared/structure.js'), import('/shared/structure-edit.js')]);
      const ent = (await import('/lib/state.js')).state.st.entities['house-b'], r = canvas.getBoundingClientRect(), ndc = new THREE.Vector2(((${SX} - r.left) / r.width) * 2 - 1, -((${SY} - r.top) / r.height) * 2 + 1);
      camera.updateMatrixWorld(); const ray = new THREE.Raycaster(); ray.setFromCamera(ndc, camera);
      const y = (ent?.pos?.[1] ?? 0) + (Number.isFinite(B0.levels?.[0]?.y) ? B0.levels[0].y : 0) + (Number.isFinite(B0.slabT) ? B0.slabT : S.GRID_DEFAULTS.slabT), h = new THREE.Vector3(), r3 = (v) => Math.round(v * 1000) / 1000;
      if (!ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -y), h)) return { hit: null };
      const [lx, , lz] = S.localizePoint(ent, h.x, h.y, h.z), e = E.pickEdge(B0, lx, lz);
      return { cam: camera.position.toArray().map(r3), local: [r3(lx), r3(lz)], edge: e && \`\${e.axis}:\${e.x},\${e.z}\`, occupied: !!e && B0.levels[0].walls.some((w) => w[0] === e.axis && w[1] === e.x && w[2] === e.z) }; })()`).catch((e) => String(e).slice(0, 120));
    const view = await evalJson(`(async () => { const { canvas } = await import('/lib/core.js'), r = canvas.getBoundingClientRect(); return { rect: [r.left, r.top, r.width, r.height].map(Math.round), dpr: devicePixelRatio, px: [${SX}, ${SY}], target: (await import('/lib/edit/structure_ui.js')).structureSelection() }; })()`).catch((e) => String(e).slice(0, 80));
    const aimPre = await aimAt();
    await press();
    const aimPost = await aimAt(), aim = { ...(typeof view === "object" ? view : { view }), pre: aimPre, post: aimPost };
    const one = await waitDisk(() => myActs().length === n0 + 1);
    const a = myActs().at(-1); const req = a?.e.body?.args;
    check("ST1 a click with the wall tool edits the SELECTED building (house-b), not the world's first: ONE act", one && req?.id === NODE.get("house-b") && req?.component === "structure", { acts: myActs().slice(n0).map((x) => [x.e.verb, x.e.body?.args?.id]), refused: await evalJson(`__refused.map((r) => r.text)`) });
    check("ST2 …with expect on the building as I saw it", JSON.stringify(req?.expect?.[0]?.value) === B0, req?.expect);
    check("ST3 …and house-a is untouched", JSON.stringify(disk().entities[NODE.get("house-a")].c.structure) === A0);
    await waitDisk(() => JSON.stringify(disk().entities[NODE.get("house-b")].c.structure) !== B0);   // the act lands before its change entry; the fold reads the change
    const B1 = JSON.stringify(disk().entities[NODE.get("house-b")].c.structure);
    const wk = (st: any) => (st?.levels?.[0]?.walls ?? []).map((w: number[]) => `${w[0]}:${w[1]},${w[2]}`);
    const b0w = wk(JSON.parse(B0)), rqw = wk(req?.value);
    const value = { b0: b0w.length, requested: rqw.length, added: rqw.filter((k: string) => !b0w.includes(k)), removed: b0w.filter((k: string) => !rqw.includes(k)) };
    const st4 = B1 !== B0 && disk().entities[NODE.get("house-b")].c.structure.levels[0].walls.length === JSON.parse(B0).levels[0].walls.length + 1;
    // on a red only: did the wall land late, or never (and what followed the act in the log)? no wait on a green
    const st4ev = st4 ? undefined : { aim, value, act: a?.seq, wallsBefore: w0, wallsAtCheck: JSON.parse(B1).levels?.[0]?.walls?.length ?? null,
      landedBy8s: await waitDisk(() => walls() === (w0 ?? -2) + 1), wallsLater: walls(), log: a ? logAfter(a.seq).slice(0, 4) : null,
      refused: await evalJson(`__refused.map((r) => r.text)`), houseB: ids.houseB };
    check("ST4 …a wall was added", st4, st4ev);
    await waitFor(`globalThis.__editWrites().undo.at(-1) === ${a?.seq}`);
    n0 = myActs().length; const nU = entries().length - 1;   // taken before the key, so the log starts at the undo request
    await key("KeyZ", { ctrlKey: true });
    check("ST5 Ctrl+Z (the editor's one undo) takes the wall away: house-b is as it was", await waitDisk(() => JSON.stringify(disk().entities[NODE.get("house-b")].c.structure) === B0 && myActs().at(-1).e.verb === "undo"),
      { wallsBefore: w0, wallsAfterUndo: walls(), acts: myActs().slice(n0).map((x) => x.e.verb), log: logAfter(nU).slice(0, 8), ids, refused: await evalJson(`__refused.map((r) => r.text)`) });
    // someone else changes house-b after my edit: my Ctrl+Z must not write over theirs
    await waitFor(`import('/lib/net.js').then((m) => JSON.stringify(m.replica.st.entities['house-b'].c.structure) === ${JSON.stringify(B0)})`);
    await press();
    await waitDisk(() => JSON.stringify(disk().entities[NODE.get("house-b")].c.structure) === B1);
    const mine = myActs().at(-1).seq; await waitFor(`globalThis.__editWrites().undo.at(-1) === ${mine}`);
    const theirs = drawRoom(emptyStructure(), { x: 0, z: 0 }, { x: 3, z: 3 });
    const bw = await bobReq("set", { id: NODE.get("house-b"), component: "structure", value: theirs });
    check("(setup) bob changes house-b after my edit", bw.ok, bw.refused);
    await waitFor(`import('/lib/net.js').then((m) => m.replica.st.entities['house-b'].c.structure.levels[0].tiles.length === 16)`);
    const nE = entries().length;
    await key("KeyZ", { ctrlKey: true });
    await sleep(1500);
    const after = disk();
    check("ST6 …then my Ctrl+Z writes nothing over bob's building, and house-a is still untouched",
      JSON.stringify(after.entities[NODE.get("house-b")].c.structure) === JSON.stringify(theirs) && JSON.stringify(after.entities[NODE.get("house-a")].c.structure) === A0,
      { written: entries().slice(nE).filter((e) => e.kind === "change").map((e) => e.body?.id), refused: await evalJson(`__refused.slice(-1).map((r) => r.text)`) });
    const panel = await evalJson(`[...document.querySelectorAll('button')].map((b) => b.textContent.trim()).filter((t) => /undo building/i.test(t))`);
    check("ST7 the Create panel has no second undo ('undo building edit'): Ctrl+Z is the one undo", Array.isArray(panel) && panel.length === 0, panel);
    await page(`const s = await import('/lib/edit/structure_ui.js'); s.setTool(null); (await import('/lib/edit/build.js')).deselectAll(); return true;`);
  }

  // ---- GH: turn and size before the click ----
  { const tool0 = await evalJson(`import('/lib/edit/build.js').then((m) => m.getTool())`);
    await page(`const b = await import('/lib/edit/build.js'); await b.holdGhost('${CRATE}', 'crate'); return b.hasGhost();`);
    await waitFor(`import('/lib/edit/build.js').then((m) => m.hasGhost())`);
    await key("KeyE"); await key("KeyE"); await key("Period");
    const pose = await evalJson(`import('/lib/edit/build.js').then((m) => m.ghostPose?.() ?? null)`);
    check("GH1 E E . turn it 30° (clockwise from above) and size it ×1.1 while it's in hand", pose && Math.abs(pose.yaw + Math.PI / 6) < 1e-6 && Math.abs(pose.scale - 1.1) < 1e-6, pose);
    check("GH2 …and E didn't switch the tool under it (the edit tool is unchanged)", (await evalJson(`import('/lib/edit/build.js').then((m) => m.getTool())`)) === tool0);
    check("GH3 the status line names the keys while it's in hand", await evalJson(`__hints.some((h) => h != null && /turn/.test(String(h)) && /size/.test(String(h)))`), await evalJson(`__hints`));
    const n0 = myActs().length;
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: SX - 120, y: SY + 40 }); await sleep(200);
    await evalJson(`import('/lib/core.js').then((m) => (m.canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: ${SX - 120}, clientY: ${SY + 40} })), true))`);
    const placed = await waitDisk(() => myActs().length === n0 + 1 && myActs().at(-1).e.verb === "create");
    const t = myActs().at(-1)?.e.body?.args?.components?.transform;
    const yaw = t ? 2 * Math.atan2(t.q[1], t.q[3]) : null;
    check("GH4 the click places it turned and sized: ONE create, yaw −30°, scale 1.1", placed && Math.abs(yaw + Math.PI / 6) < 1e-3 && t.scale.every((v: number) => Math.abs(v - 1.1) < 1e-6), { t, acts: myActs().slice(n0).map((x) => x.e.verb) });
    check("GH5 the status line is given back once it's placed", await waitFor(`__hints.at(-1) === null`, 2000), await evalJson(`__hints.slice(-2)`));
  }

  const ghThing = myActs().at(-1)?.e.body?.args?.id;   // GH's crate: SC's subject, taken before SD writes its own acts
  // ---- SD: a scale drag streams to the others, as a move or a turn does (G3-029) ----
  // Its own subject: a box made for it 4.5 m ahead of the camera, nearer than anything the earlier sections built. Two drags: the gizmo's
  // scale (gizmo.js, driven at its controls as client-check G does) and the mesh drag (build.js, a real press on the box
  // where no gizmo handle is hot: a hot handle owns the press).
  { const seen: any[] = []; const onDrag = (ev: any) => { const m = JSON.parse(String(ev.data)); if (m.type === "drag") seen.push(m); };
    bob.addEventListener("message", onDrag);
    const frame = () => evalJson(`new Promise((r) => requestAnimationFrame(() => r(true)))`);   // one frame: the build loop reads the pointer
    const made = await page(`const c = await import('/lib/core.js'), T = c.THREE; const f = c.camera.getWorldDirection(new T.Vector3()); f.y = 0; f.normalize();
      const o = c.camera.getWorldPosition(new T.Vector3()); const g = (await import('/lib/terrain.js')).heightAt?.(o.x + f.x * 4.5, o.z + f.z * 4.5) ?? 0;
      const r = await (await import('/lib/net.js')).sendRequest('create', { id: '$new', components: { transform: { pos: [o.x + f.x * 4.5, g, o.z + f.z * 4.5], q: [0, 0, 0, 1], scale: [1, 1, 1] }, mesh: { shape: 'box', size: [1.6, 1.6, 1.6] }, label: 'sd-box' } });
      return r.ok ? r.ids?.['$new'] ?? null : JSON.stringify(r.refused);`);
    const box = typeof made === "string" && !made.startsWith("{") ? made : null;
    check("SD (setup) a box for SD is made and drawn", !!box && await waitFor(`import('/lib/world.js').then((m) => !!m.entities.get('${box}'))`, 12000), made);
    await page(`(await import('/lib/scenegraph.js')).sceneSelect('${box}'); (await import('/lib/edit/build.js')).setTool('scale'); return true;`);
    check("SD (setup) the scale gizmo is on the box", await waitFor(`globalThis.__gizmo?.().attached === '${box}' && globalThis.__gizmo?.().mode === 'scale'`), await evalJson(`({ attached: globalThis.__gizmo?.().attached, mode: globalThis.__gizmo?.().mode })`));
    const sx = () => evalJson(`import('/lib/world.js').then((m) => m.entities.get('${box}')?.scale.x ?? null)`);

    // SD-G: the gizmo's scale drag
    let n0 = myActs().length; seen.length = 0;
    await evalJson(`(() => { const c = globalThis.__gizmo().controls; c.dispatchEvent({ type: 'dragging-changed', value: true }); c.object.scale.multiplyScalar(1.5); c.dispatchEvent({ type: 'objectChange' }); return true; })()`);
    check("SD-G1 the gizmo's scale drag streams the size to the others (Bob sees ×1.5 before the release)",
      await waitDisk(() => seen.some((m) => m.id === box && !m.end && Array.isArray(m.scale) && Math.abs(m.scale[0] - 1.5) < 1e-3), 3000), seen.slice(-2));
    await evalJson(`(() => { globalThis.__gizmo().controls.dispatchEvent({ type: 'dragging-changed', value: false }); return true; })()`);
    check("SD-G2 …its release is ONE set of the box's transform", await waitDisk(() => myActs().length === n0 + 1 && myActs().at(-1).e.verb === "set" && myActs().at(-1).e.body?.args?.id === box), myActs().slice(n0).map((x) => x.e.body?.args));

    // SD-M: the mesh drag. The box alone is in this viewer's view for it (myview.js isolate: the others aren't drawn or
    // clickable, so the press can land only on the box), at a point on its mesh with no gizmo handle hot
    await evalJson(`Promise.all([import('/lib/edit/myview.js'), import('/lib/world.js')]).then(([v, w]) => (v.setIsolate(['${box}'], () => null, [...w.entities.keys()]), true))`);
    const cands = await evalJson(`Promise.all([import('/lib/core.js'), import('/lib/world.js')]).then(([c, w]) => { const T = c.THREE, o = w.entities.get('${box}');
      const b = new T.Box3().setFromObject(o), out = [], rc = new T.Raycaster(), targets = [o];
      for (const u of [0.15, 0.85, 0.3, 0.7]) for (const v of [0.2, 0.8, 0.5]) {
        const p = new T.Vector3(b.min.x + (b.max.x - b.min.x) * u, b.min.y + (b.max.y - b.min.y) * v, b.min.z + (b.max.z - b.min.z) * (1 - u)).project(c.camera);
        rc.setFromCamera(new T.Vector2(p.x, p.y), c.camera); const h = rc.intersectObjects(targets, true)[0]; let r = h?.object; while (r && !r.userData.entityId) r = r.parent;
        const x = Math.round((p.x + 1) / 2 * innerWidth), y = Math.round((1 - p.y) / 2 * innerHeight);
        if (r?.userData.entityId === '${box}' && x > 8 && y > 8 && x < innerWidth - 8 && y < innerHeight - 8) out.push({ x, y }); }
      return out; })`) ?? [];
    let at: any = null;
    for (const p of cands) { await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...p }); await frame(); await frame();
      if (!(await evalJson(`globalThis.__gizmo?.().controls?.axis ?? null`))) { at = p; break; } }
    check("SD (setup) a point on the box clear of the gizmo's handles", !!at, { cands });
    const s0 = await sx(); n0 = myActs().length; seen.length = 0;
    if (at) {
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button: "left", clickCount: 1 });
      for (let k = 1; k <= 10; k++) { await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x + k * 8, y: at.y, button: "left", buttons: 1 }); await frame(); }
      await waitFor(`import('/lib/world.js').then((m) => (m.entities.get('${box}')?.scale.x ?? 0) > ${s0 ?? 1e9} * 1.2)`, 4000);
    }
    const mid = await sx(); const id = await evalJson(`globalThis.__gizmo?.().attached ?? null`);
    check("SD (setup) the press is on the box, and the mesh drag scales it in the page", id === box && s0 != null && mid != null && mid > s0 * 1.2, { id, box, s0, mid, at });
    check("SD1 the mesh drag's live samples carry its scale to the others (Bob sees it grow before the release)",
      await waitDisk(() => seen.some((m) => m.id === box && !m.end && Array.isArray(m.scale) && m.scale[0] > s0 * 1.2), 3000), seen.slice(-3));   // the relay is a hop behind the page
    if (at) await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: at.x + 80, y: at.y, button: "left", clickCount: 1 });
    check("SD2 the release is ONE act, a set of the box's transform", await waitDisk(() => myActs().length === n0 + 1 && myActs().at(-1).e.verb === "set" && myActs().at(-1).e.body?.args?.id === box), myActs().slice(n0).map((x) => x.e.body?.args));
    // the last sample carries the size too: a drag back to its start writes nothing, and then only this sample can put a
    // watcher's preview back (bot #391 2)
    const fin = await sx();
    check("SD3 …and the drag's last sample (end) carries the size it ended at", fin != null && await waitDisk(() => seen.some((m) => m.id === box && m.end && Array.isArray(m.scale) && Math.abs(m.scale[0] - fin) < 1e-3), 3000), { fin, last: seen.slice(-2) });
    bob.removeEventListener("message", onDrag);
    // off WITH every id, as the product's own turn-off does (layout.js): without them only the kept box is re-shown
    await evalJson(`Promise.all([import('/lib/edit/myview.js'), import('/lib/world.js')]).then(([v, w]) => (v.setIsolate(null, () => null, [...w.entities.keys()]), true))`);
    check("SD (teardown) the isolate is off: nothing is left hidden in this view", await waitFor(`import('/lib/world.js').then((m) => [...m.entities.values()].every((o) => !o || o.visible))`, 3000),
      await evalJson(`import('/lib/world.js').then((m) => [...m.entities].filter(([, o]) => o && !o.visible).map(([id]) => id))`));
    await page(`(await import('/lib/edit/build.js')).setTool('move'); return true;`);
  }

  // ---- SC: a new script from the Inspector ----
  { const thing = ghThing;
    await page(`(await import('/lib/scenegraph.js')).sceneSelect('${thing}'); return true;`);
    const btn = `[...document.querySelectorAll('[data-frame="inspector"] button')].find((b) => /Add Script/.test(b.textContent))`;
    // the Inspector is the crate's (its #handle, a prefix of its id), not the last subject's still painted
    const mine = `[...document.querySelectorAll('[data-frame="inspector"] button')].some((b) => /^#\\w+$/.test(b.textContent.trim()) && '${thing}'.startsWith(b.textContent.trim().slice(1)))`;
    check("SC1 the Inspector offers 'Add Script…' on the selected thing", await waitFor(`${mine} && !!(${btn}) && !(${btn}).disabled`), await evalJson(`[...document.querySelectorAll('[data-frame="inspector"] button')].map((b) => b.textContent).slice(0, 30)`));
    await evalJson(`(${btn})?.click(), true`);
    check("SC2 …it opens the card, a template that runs as it stands already in it", await waitFor(`!!document.querySelector('#script-new .sn-src') && /world\\.on\\("use"/.test(document.querySelector('#script-new .sn-src').value)`));
    const n0 = myActs().length;
    await evalJson(`(() => { const n = document.querySelector('#script-new .sn-name'); if (!n) return false; n.value = 'Greeter'; document.querySelector('#script-new .sn-ok').click(); return true; })()`);
    const made = await waitDisk(() => myActs().length === n0 + 1);
    const b = myActs().at(-1)?.e; const ops = b?.body?.args?.requests ?? [];
    check("SC3 Create: ONE act, script:greeter + its use reaction on the crate (the upload isn't an act)", made && b.verb === "batch" && ops.some((o: any) => o.args?.component === "script:greeter") && ops.some((o: any) => o.args?.component === "reactions") && ops.every((o: any) => o.args?.id === thing),
      { acts: myActs().slice(n0).map((x) => x.e.verb), refused: await evalJson(`__refused.map((r) => r.text)`), card: await evalJson(`document.querySelector('#script-new .sn-err')?.textContent ?? null`) });
    check("SC4 …and the card closes", await waitFor(`!document.querySelector('#script-new')`));
    const used = await bobReq("use", { id: thing });
    check("SC5 another builder's use runs it (Bob's): the counter it keeps is on the record, and it spoke", used.ok && await waitDisk(() => disk().entities[thing]?.c["local/counter"]?.n === 1) && entries().some((e) => e.kind === "say" && /used me \(1\)/.test(e.body?.text ?? "")), [used.refused, disk().entities[thing]?.c["local/counter"]]);
    // a roleless person uses it too (G4-135): a fresh socket with no roles: entry, holding the default role, which is
    // member for the while (a founded world's default is builder); the default goes back after
    const dr0 = disk().entities["@world"]?.c?.["default-role"];
    const setDefault = (v: any) => page(`const m = await import('/lib/net.js'); return (await m.sendRequest(${v == null ? `'delete', { id: '@world', component: 'default-role' }` : `'set', { id: '@world', component: 'default-role', value: ${JSON.stringify(v)} }`})).ok;`);
    check("(setup) the default role is member for now", (await setDefault({ ...(dr0 ?? {}), role: "member" })) === true);
    const carol = new WebSocket(BASE.replace("http", "ws") + "/ws"); const cr = new Map(); let cn = 0; let CAROL = "", CROLE = "";
    carol.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); if (m.type === "reply") cr.get(m.id)?.(m.reply); if (m.type === "snapshot" && m.actor) { CAROL = m.actor; CROLE = m.yourRights?.role ?? ""; } };
    await new Promise((r, j) => { carol.onopen = r; carol.onerror = j; });
    carol.send(JSON.stringify({ type: "join", hello: helloOf(), world: WORLD, id: "carol", avatar: "", replica: true }));
    const carolIn = await waitDisk(() => !!CAROL, 6000);
    const cUsed = await new Promise<any>((res) => { const id = `c${++cn}`; cr.set(id, res); carol.send(JSON.stringify({ type: "request", id, verb: "use", args: { id: thing } })); setTimeout(() => res({ ok: false, refused: { code: "timeout" } }), 6000); });
    check("SC5b a roleless member's use runs it too (Carol: no role given, the default member): the counter is 2, and it spoke", carolIn && CROLE === "member" && cUsed.ok && await waitDisk(() => disk().entities[thing]?.c["local/counter"]?.n === 2) && entries().some((e) => e.kind === "say" && /used me \(2\)/.test(e.body?.text ?? "")),
      [CAROL, CROLE, cUsed.refused, disk().entities[thing]?.c["local/counter"]]);
    carol.close();
    check("(setup) the default role is put back", (await setDefault(dr0 ?? null)) === true);
    check("SC6 the Inspector lists it under Scripts", await waitFor(`[...document.querySelectorAll('[data-frame="inspector"]')].some((f) => /greeter/.test(f.textContent))`, 6000));
  }
  check("errors: no page error", await evalJson(`__errs.length === 0`), await evalJson(`__errs`));
  bob.close();
} catch (e) { check("the run threw", false, String(e?.stack ?? e)); }
console.log(`[build-probe] ${tally.passed} passed, ${tally.failed} failed`);
await cleanup(tally.failed ? 1 : 0);
process.exit(tally.failed ? 1 : 0);
