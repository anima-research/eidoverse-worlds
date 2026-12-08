// test/protocol/build-probe.ts — ship-list group B (10-07) in a real browser: one headless Chromium against a scratch
// sequencer (test/harness/harness.ts scratchBench), run under the house guards like client-check:
//   code/scripts/eido-probe.sh -C <worktree> -t 400 test/protocol/build-probe.ts      (a host's own guard script, outside this repo; test:protocol's `build-client` runs guarded when the host sets PROTOCOL_HEADLESS_LOCK and PROTOCOL_PERF_GUARD: test/gate/run.ts)
//   ST  a building edit lands on the SELECTED building (not the world's first), as ONE act with expect; Ctrl+Z (the
//       editor's one undo) puts it back; after someone else changes it, Ctrl+Z writes nothing over their work; the
//       Create panel has no second "undo building edit"
//   GH  placing a model: E turns it and . sizes it BEFORE the click (the status line says so), and the click
//       places it turned and sized, as ONE create (Q and , aren't driven)
//       GH6 the click that places it keeps a picture pick still uploading (it lands in hand after, as on main)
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
import { READ_VERBS } from "../../shared/protocol/authority/reads.js";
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
const SX = 760, SY = 470;   // the viewport point GH aims at (client-check's place point: the ground in view); ST's H is the view's centre and its wall presses are projected (aimPx)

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
  { // where the centre of the view meets the floor plane of a building (y = its slab's top), then two buildings: A first (the
    // world's first building), B near that point so the click lands on the edge between B's cells (1, 0) and (1, 1), at local (1.5, 1).
    // H is taken from the camera the presses are made from, once it is at rest: my body arrives a few seconds after boot
    // and the follow camera moves from the boot pose to behind it (controller.js updateFollowCamera). It was taken from the
    // boot camera at the fixed pixel (SX, SY); on Windows CI's 1264x649 canvas (1280x800 on Linux) that pixel meets the floor
    // under the spawn, so house-b (3 x 3 m) was built around my body, the follow camera's boom hit its back wall and pulled
    // the eye in, and B's point projected below and right of the canvas: no press (CI 46336418966; local repro at 1264x649).
    // The view's centre (H) is the same floor point at any canvas size, ~3.5 m ahead. B's aim point (A) is OFF it, 1 m to the
    // camera's right and 1 m farther, in the camera's own frame (the spawn's yaw turns the camera): at the exact centre hitGrid's
    // NDC is 0 on both axes, so a wall tool that mirrored an axis or ignored the pointer would still pick the aimed edge.
    // Offset, A is on the canvas at 1264x649 and 1280x800, and B stays clear of my body and the boom
    const rest = `(async () => { const [{ camera }, { getMe }] = await Promise.all([import('/lib/core.js'), import('/lib/player/mybody.js')]);
      if (!getMe()) return false; const p0 = camera.position.clone(), q0 = camera.quaternion.clone();   // at rest: still across ten rendered frames
      for (let i = 0; i < 10; i++) await new Promise((frame) => requestAnimationFrame(frame));
      const m = camera.position.distanceTo(p0), rad = camera.quaternion.angleTo(q0); globalThis.__restMoved = { m: +m.toPrecision(3), rad: +rad.toPrecision(3) }; return m < 1e-3 && rad < 1e-3; })()`;
    check("(setup) my body is in and the follow camera has come to rest", await waitFor(rest, 30000),   // 30 s for the body, as party-probe and xss-probe allow
      await evalJson(`Promise.all([import('/lib/core.js'), import('/lib/player/mybody.js')]).then(([{ camera }, { getMe }]) => ({ body: !!getMe(), cam: camera.position.toArray().map((v) => Math.round(v * 1000) / 1000), movedOver10Frames: globalThis.__restMoved ?? null }))`));
    const G = await page(`const [{ THREE, camera }, S] = await Promise.all([import('/lib/core.js'), import('/shared/structure.js')]); camera.updateMatrixWorld();
      const ray = new THREE.Raycaster(), h = new THREE.Vector3(); ray.setFromCamera(new THREE.Vector2(0, 0), camera);   // the floor plane: B's level 0 at y 0, its slab's top
      if (!ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -S.GRID_DEFAULTS.slabT), h)) return null;
      const fwd = camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize(), right = new THREE.Vector3(-fwd.z, 0, fwd.x);   // right of a camera looking along fwd
      const r3 = (v) => Math.round(v * 1000) / 1000; return { H: h.toArray().map(r3), A: h.clone().add(right).add(fwd).toArray().map(r3) };`);
    const H = G?.H, A = G?.A;
    const room = drawRoom(emptyStructure(), { x: 0, z: 0 }, { x: 2, z: 2 });
    const T = (p: number[]) => ({ pos: p, q: [0, 0, 0, 1], scale: [1, 1, 1] });
    const mk = (id: string, p: number[]) => page(`const m = await import('/lib/net.js'); return (await m.sendRequest('create', { id: '${id}', model: '${CRATE}', components: { transform: ${JSON.stringify(T(p))}, structure: ${JSON.stringify(room)} } })).ok;`);
    const okA = !!G && await mk("house-a", [H[0] - 14, 0, H[2]]), okB = !!G && await mk("house-b", [A[0] - 1.5, 0, A[2] - 1]);   // B's local (1.5, 1) on A
    for (const n of NAMES) NODE.set(n, await evalJson(`'${n}'`));   // the ids the authority minted for them
    check("(setup) two buildings: house-a (the world's first) and house-b around the aim point", okA && okB, G);
    if (!G) await die(1, "the view's centre never meets the floor");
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
    // the click aims at the edge between B's cells (1, 0) and (1, 1), local (1.5, 1) on its floor plane, from the camera as it is when it clicks:
    // every import is awaited first; from the projection to the mousedown there is no await, so no frame moves the camera between them.
    // A fixed pixel lands wherever the camera happens to be: my body arrives a few seconds after boot and the follow
    // camera glides from the boot pose (where H was once taken) to behind it (controller.js updateFollowCamera), so the click
    // fell on a free edge (a pass) or on one of B's own walls (Windows CI 46313302970: edge 0:1,0, added []). B is
    // unrotated at scale 1 (T), so its local point is its pos + (1.5, y, 1). A point behind the camera (a mirrored pixel)
    // or off the canvas (no real mouse could press there) presses nothing: the press answers px null (with where the camera was), and ST1 is red with no act
    const aimPx = (then = "") => `(async () => { const [{ THREE, canvas, camera }, S, { myState }, { getMe }, st] = await Promise.all([import('/lib/core.js'), import('/shared/structure.js'), import('/lib/player/controller.js'), import('/lib/player/mybody.js'), import('/lib/state.js').then((m) => m.state)]), B0 = ${B0};
      const ent = st.st.entities['house-b'], r = canvas.getBoundingClientRect();
      const y = (ent?.pos?.[1] ?? 0) + (Number.isFinite(B0.levels?.[0]?.y) ? B0.levels[0].y : 0) + (Number.isFinite(B0.slabT) ? B0.slabT : S.GRID_DEFAULTS.slabT);
      camera.updateMatrixWorld(); const w = new THREE.Vector3(ent.pos[0] + 1.5, y, ent.pos[2] + 1), p = w.clone().project(camera), px = [r.left + (p.x + 1) / 2 * r.width, r.top + (1 - p.y) / 2 * r.height];
      // where the camera was and where B's point fell, every press: the evidence a red needs (off: the pixel a refused press would have been)
      const r3 = (v) => Math.round(v * 1000) / 1000, look = camera.getWorldDirection(new THREE.Vector3());
      const at = { cam: camera.position.toArray().map(r3), look: look.toArray().map(r3), body: getMe() ? [myState.pos.x, myState.pos.y, myState.pos.z].map(r3) : null, point: w.toArray().map(r3), ndc: [p.x, p.y, p.z].map(r3), px: px.map(Math.round), rect: [r.left, r.top, r.width, r.height].map(Math.round) };
      if (p.z > 1 || px[0] < r.left || px[0] >= r.right || px[1] < r.top || px[1] >= r.bottom) return { ...at, px: null, off: at.px }; ${then} return at; })()`;
    const AIMED = "0:1,1";   // that edge's key: axis 0 at (1, 1), as structure walls are [axis, x, z]
    const press = () => evalJson(aimPx(`canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: px[0], clientY: px[1] }));`));
    // a recompute of the wall tool's aim (its own functions, against B0) on a red: pre, where a press projected a moment
    // earlier would land; post, where the pressed pixel lands just after. The requested value below is what decides
    const aimAt = (px: number[] | null) => !px ? Promise.resolve("B's aim point is behind the camera or off the canvas") : evalJson(`(async () => { const B0 = ${B0}, [{ THREE, canvas, camera }, S, E] = await Promise.all([import('/lib/core.js'), import('/shared/structure.js'), import('/shared/structure-edit.js')]);
      const ent = (await import('/lib/state.js')).state.st.entities['house-b'], r = canvas.getBoundingClientRect(), ndc = new THREE.Vector2(((${px[0]} - r.left) / r.width) * 2 - 1, -((${px[1]} - r.top) / r.height) * 2 + 1);
      camera.updateMatrixWorld(); const ray = new THREE.Raycaster(); ray.setFromCamera(ndc, camera);
      const y = (ent?.pos?.[1] ?? 0) + (Number.isFinite(B0.levels?.[0]?.y) ? B0.levels[0].y : 0) + (Number.isFinite(B0.slabT) ? B0.slabT : S.GRID_DEFAULTS.slabT), h = new THREE.Vector3(), r3 = (v) => Math.round(v * 1000) / 1000;
      if (!ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -y), h)) return { hit: null };
      const [lx, , lz] = S.localizePoint(ent, h.x, h.y, h.z), e = E.pickEdge(B0, lx, lz);
      return { cam: camera.position.toArray().map(r3), local: [r3(lx), r3(lz)], edge: e && \`\${e.axis}:\${e.x},\${e.z}\`, occupied: !!e && B0.levels[0].walls.some((w) => w[0] === e.axis && w[1] === e.x && w[2] === e.z) }; })()`).catch((e) => String(e).slice(0, 120));
    const view = await evalJson(`(async () => { const { canvas } = await import('/lib/core.js'), r = canvas.getBoundingClientRect(); return { rect: [r.left, r.top, r.width, r.height].map(Math.round), dpr: devicePixelRatio, target: (await import('/lib/edit/structure_ui.js')).structureSelection() }; })()`).catch((e) => String(e).slice(0, 80));
    const at0 = await evalJson(aimPx()), aimPre = await aimAt(at0?.px ?? null);
    const at1 = await press(), px = at1?.px ?? null;
    const aimPost = await aimAt(px), aim = { ...(typeof view === "object" ? view : { view }), pre: aimPre, post: aimPost };   // where the camera was at the press: ST1's at1
    const one = await waitDisk(() => myActs().length === n0 + 1);
    const a = myActs().at(-1); const req = a?.e.body?.args;
    check("ST1 a click with the wall tool edits the SELECTED building (house-b), not the world's first: ONE act", one && req?.id === NODE.get("house-b") && req?.component === "structure", { G, at1, acts: myActs().slice(n0).map((x) => [x.e.verb, x.e.body?.args?.id]), refused: await evalJson(`__refused.map((r) => r.text)`) });
    check("ST2 …with expect on the building as I saw it", JSON.stringify(req?.expect?.[0]?.value) === B0, req?.expect);
    check("ST3 …and house-a is untouched", JSON.stringify(disk().entities[NODE.get("house-a")].c.structure) === A0);
    await waitDisk(() => JSON.stringify(disk().entities[NODE.get("house-b")].c.structure) !== B0);   // the act lands before its change entry; the fold reads the change
    const B1 = JSON.stringify(disk().entities[NODE.get("house-b")].c.structure);
    const wk = (st: any) => (st?.levels?.[0]?.walls ?? []).map((w: number[]) => `${w[0]}:${w[1]},${w[2]}`);
    const b0w = wk(JSON.parse(B0)), rqw = wk(req?.value);
    const value = { b0: b0w.length, requested: rqw.length, added: rqw.filter((k: string) => !b0w.includes(k)), removed: b0w.filter((k: string) => !rqw.includes(k)) };
    const landed = wk(JSON.parse(B1)).filter((k: string) => !b0w.includes(k));   // the one wall added must be the edge aimed at (between cells (1, 0) and (1, 1))
    const st4 = JSON.parse(B1).levels[0].walls.length === b0w.length + 1 && JSON.stringify(landed) === JSON.stringify([AIMED]);
    // on a red only: did the wall land late, or never (and what followed the act in the log)? no wait on a green
    const st4ev = st4 ? undefined : { press: at1 && { px: at1.px, off: at1.off, ndc: at1.ndc, cam: at1.cam }, value, landed, aimed: AIMED, act: a?.seq, wallsBefore: w0, wallsAtCheck: JSON.parse(B1).levels?.[0]?.walls?.length ?? null,
      landedBy8s: await waitDisk(() => walls() === (w0 ?? -2) + 1), wallsLater: walls(), log: a ? logAfter(a.seq).slice(0, 4) : null,
      refused: await evalJson(`__refused.map((r) => r.text)`), aim };   // aim last, the bulkiest; aim.target is the selected id (house-b's is in ST0)
    check("ST4 …a wall was added, on the edge aimed at (0:1,1)", st4, st4ev);
    await waitFor(`globalThis.__editWrites().undo.at(-1) === ${a?.seq}`);
    n0 = myActs().length; const nU = entries().length - 1;   // taken before the key, so the log starts at the undo request
    await key("KeyZ", { ctrlKey: true });
    check("ST5 Ctrl+Z (the editor's one undo) takes the wall away: house-b is as it was", await waitDisk(() => JSON.stringify(disk().entities[NODE.get("house-b")].c.structure) === B0 && myActs().at(-1).e.verb === "undo"),
      { wallsBefore: w0, wallsAfterUndo: walls(), acts: myActs().slice(n0).map((x) => x.e.verb), log: logAfter(nU).slice(0, 8), ids, refused: await evalJson(`__refused.map((r) => r.text)`) });
    // someone else changes house-b after my edit: my Ctrl+Z must not write over theirs
    await waitFor(`import('/lib/net.js').then((m) => JSON.stringify(m.replica.st.entities['house-b'].c.structure) === ${JSON.stringify(B0)})`);
    const at2 = await press(), px2 = at2?.px ?? null;
    const again = await waitDisk(() => JSON.stringify(disk().entities[NODE.get("house-b")].c.structure) === B1);
    const mine = myActs().at(-1).seq, undoable = await waitFor(`globalThis.__editWrites().undo.at(-1) === ${mine}`);
    // ST6 tests my undo against bob's later edit: without my second edit (pressed, landed, and the undo's own) it would pass vacuously
    check("(setup) my wall again, the edit my Ctrl+Z would undo: pressed, landed, and on the undo stack", !!px2 && again && undoable, { at2, again, undoable });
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
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: SX - 120, y: SY + 40 });
    await evalJson(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);   // the aim follows the pointer
    await evalJson(`import('/lib/core.js').then((m) => (m.canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: ${SX - 120}, clientY: ${SY + 40} })), true))`);
    const placed = await waitDisk(() => myActs().length === n0 + 1 && myActs().at(-1).e.verb === "create");
    const t = myActs().at(-1)?.e.body?.args?.components?.transform;
    const yaw = t ? 2 * Math.atan2(t.q[1], t.q[3]) : null;
    check("GH4 the click places it turned and sized: ONE create, yaw −30°, scale 1.1", placed && Math.abs(yaw + Math.PI / 6) < 1e-3 && t.scale.every((v: number) => Math.abs(v - 1.1) < 1e-6), { t, acts: myActs().slice(n0).map((x) => x.e.verb) });
    check("GH5 the status line is given back once it's placed", await waitFor(`__hints.at(-1) === null`, 2000), await evalJson(`__hints.slice(-2)`));
  }

  const ghThing = myActs().at(-1)?.e.body?.args?.id;   // GH's crate: SC's subject, taken before SD writes its own acts
  // ---- SD: a scale drag streams to the others, as a move or a turn does (G3-029) ----
  // Its own subject: a box made for it 4.5 m ahead of this viewer's body. Two drags: the gizmo's
  // scale (gizmo.js, driven at its controls as client-check G does) and the mesh drag (build.js, a real press on the box
  // where no gizmo handle is hot: a hot handle owns the press).
  { const seen: any[] = []; const onDrag = (ev: any) => { const m = JSON.parse(String(ev.data)); if (m.type === "drag") seen.push(m); };
    bob.addEventListener("message", onDrag);
    const frame = () => evalJson(`new Promise((r) => requestAnimationFrame(() => r(true)))`);   // one frame: the build loop reads the pointer
    const still = () => evalJson(`import('/lib/core.js').then((c) => new Promise((r) => { const t0 = performance.now(); let last = '', same = 0;
      const tick = () => { const now = c.camera.matrixWorld.elements.map((v) => v.toFixed(4)).join(); same = now === last ? same + 1 : 0; last = now;
        if (same >= 5) r(true); else if (performance.now() - t0 > 20000) r(false); else requestAnimationFrame(tick); }; requestAnimationFrame(tick); }))`);
    // At the 1264x649 canvas on CI, the crate placed in GH lands right beside my body. When the crate finishes loading,
    // it pushes my body aside, and the camera moves in close and turns by about 40° (controller.js updateFollowCamera:
    // the boom stops at the crate's collider). On a slow runner the crate finished loading after the box below was
    // placed. The box was placed ahead of the old view, so it ended up off the canvas, and the mesh drag found no point
    // on it (#386, macOS CI 47083152844). So the box is now placed only after the crate has its collider and no model is
    // still loading.
    check("SD (setup) the crate from GH has a collider in this view, and no model is still loading", await waitFor(`Promise.all([import('/lib/colliders.js'), import('/lib/realize/models.js')]).then(([c, m]) => c.colliders.has('${ghThing}') && m.promoteTailPending() === 0)`, 30000),
      await evalJson(`Promise.all([import('/lib/world.js'), import('/lib/colliders.js'), import('/lib/realize/models.js')]).then(([w, c, m]) => ({ id: '${ghThing}', drawn: !!w.entities.get('${ghThing}'), solid: c.colliders.has('${ghThing}'), pending: m.promoteTailPending() }))`));
    check("SD (setup) the view holds still for 5 frames before the box is placed ahead of it", await still());
    const made = await page(`const c = await import('/lib/core.js'), T = c.THREE; const f = c.camera.getWorldDirection(new T.Vector3()); f.y = 0; f.normalize();
      const o = (await import('/lib/player/controller.js')).myState.pos; const x = o.x + f.x * 4.5, z = o.z + f.z * 4.5; const g = (await import('/lib/terrain.js')).heightAt?.(x, z) ?? 0;
      const r = await (await import('/lib/net.js')).sendRequest('create', { id: '$new', components: { transform: { pos: [x, g, z], q: [0, 0, 0, 1], scale: [1, 1, 1] }, mesh: { shape: 'box', size: [1.6, 1.6, 1.6] }, label: 'sd-box' } });
      return r.ok ? r.ids?.['$new'] ?? null : JSON.stringify(r.refused);`);
    const box = typeof made === "string" && !made.startsWith("{") ? made : null;
    check("SD (setup) a box for SD is made and drawn", !!box && await waitFor(`import('/lib/world.js').then((m) => !!m.entities.get('${box}'))`, 12000), made);
    await page(`(await import('/lib/scenegraph.js')).sceneSelect('${box}'); (await import('/lib/edit/build.js')).setTool('scale'); return true;`);
    check("SD (setup) the scale gizmo is on the box", await waitFor(`globalThis.__gizmo?.().attached === '${box}' && globalThis.__gizmo?.().mode === 'scale'`), await evalJson(`({ attached: globalThis.__gizmo?.().attached, mode: globalThis.__gizmo?.().mode })`));
    const sx = () => evalJson(`import('/lib/world.js').then((m) => m.entities.get('${box}')?.scale.x ?? null)`);

    // SD-G: the gizmo's scale drag. gizmo.js sends at most one sample per 66 ms, timed from the last sample of ANY drag,
    // so whether a given sample leaves depends on how fast the rows before it ran (12-02 CI: a fast runner's G3 came
    // within 66 ms of G1's sample and its ×2.25 never left). The rows read what this page sent (a tap on its socket)
    // instead of assuming, and re-fire objectChange each frame (a pointer still moving; one held still sends nothing,
    // so a held-back sample waits for the release) until a sample leaves.
    await evalJson(`import('/lib/net.js').then(({ net }) => { const ws = net.ws, send0 = ws.send, out = [], replies = new Map();
      ws.send = function (d) { try { out.push(JSON.parse(d)); } catch { /* not a frame this tap reads */ } return send0.call(this, d); };
      const onMsg = (ev) => { try { const m = JSON.parse(ev.data); if (m.type === 'reply') replies.set(m.id, !!m.reply?.ok); } catch { /* binary */ } };
      ws.addEventListener('message', onMsg);
      globalThis.__sdTap = { out, replies, off: () => { delete ws.send; ws.removeEventListener('message', onMsg); } }; return true; })`);
    // press, size ×k, and hold until a sample leaves (600 frames at most); `then` runs in that same task, and `after` is
    // what the page sent from then on
    const drag = (k: string, then = "") => evalJson(`new Promise((done) => { const c = globalThis.__gizmo().controls, tap = globalThis.__sdTap, k0 = tap.out.length; let f = 0;
      c.dispatchEvent({ type: 'dragging-changed', value: true }); c.object.scale.multiplyScalar(${k});
      const tick = () => { c.dispatchEvent({ type: 'objectChange' }); const s = tap.out.slice(k0).find((m) => m.type === 'drag' && !m.end && m.id === '${box}');
        if (!s && ++f < 600) { requestAnimationFrame(tick); return; }
        const k1 = tap.out.length; ${then}; done({ sample: s?.scale ?? null, frames: f, after: tap.out.slice(k1) }); };
      tick(); })`);
    const release = `c.dispatchEvent({ type: 'dragging-changed', value: false })`;
    const writing = (m: any) => m?.type === "request" && !Object.hasOwn(READ_VERBS, m.verb);   // the page reads too (inspect, history). Keyed off the read list: a read it lacks is a false red, never a missed write
    let n0 = myActs().length; seen.length = 0;
    const g1 = await drag("1.5");
    check("SD-G1 the gizmo's scale drag streams the size to the others (Bob sees ×1.5 before the release)",
      Math.abs(g1?.sample?.[0] - 1.5) < 1e-3 && await waitDisk(() => seen.some((m) => m.id === box && !m.end && Array.isArray(m.scale) && Math.abs(m.scale[0] - 1.5) < 1e-3)), { sent: g1, seen: seen.slice(-2) });
    await evalJson(`(() => { const c = globalThis.__gizmo().controls; ${release}; return true; })()`);
    check("SD-G2 …its release is ONE set of the box's transform", await waitDisk(() => myActs().length === n0 + 1 && myActs().at(-1).e.verb === "set" && myActs().at(-1).e.body?.args?.id === box), myActs().slice(n0).map((x) => x.e.body?.args));
    const logged = () => evalJson(`import('/lib/edit/inspect.js').then((m) => [].concat(m.foldRecord('${box}')?.scale ?? null)[0])`);
    check("SD-G3 (setup) this viewer has folded the ×1.5", await waitFor(`import('/lib/edit/inspect.js').then((m) => Math.abs([].concat(m.foldRecord('${box}')?.scale)[0] - 1.5) < 1e-3)`), await logged());
    n0 = myActs().length; seen.length = 0;
    // the drag back runs in the task that sent the ×2.25, so it is inside the throttle on any runner. That is G3's
    // precondition, not its property: with no sample of its own, only the end sample can put Bob back at ×1.5
    const g3 = await drag("1.5", `c.object.scale.divideScalar(1.5); c.dispatchEvent({ type: 'objectChange' }); ${release}`);
    const g3back = (g3?.after ?? []).filter((m: any) => m.type === "drag" && !m.end);
    check("SD-G3 (setup) the page sent the ×2.25 sample; the 66 ms throttle held back the drag back to ×1.5",
      Math.abs(g3?.sample?.[0] - 2.25) < 1e-3 && g3back.length === 0, { sample: g3?.sample, frames: g3?.frames, back: g3back });
    const lastOf = () => seen.filter((m) => m.id === box).at(-1);
    check("SD-G3 (setup) Bob saw the mid-drag ×2.25", await waitDisk(() => seen.some((m) => m.id === box && !m.end && Math.abs(m.scale?.[0] - 2.25) < 1e-3)), seen.slice(-2));
    check("SD-G3 a drag back to the logged size inside the 66 ms throttle ends with Bob at ×1.5 (the release's own sample: setting the unchanged transform repaints nothing)",
      await waitDisk(() => lastOf()?.end === true && Math.abs(lastOf().scale?.[0] - 1.5) < 1e-3), { last: lastOf(), acts: myActs().slice(n0).map((x) => x.e.body?.args) });
    // what G3's release wrote (an unchanged set) is answered and on disk before G4 counts: on a slow authority it landed
    // inside G4's window and was read as G4's write (12-02 CI)
    const g3req = JSON.stringify((g3?.after ?? []).filter(writing).map((m: any) => m.id));
    const g3ok = await waitFor(`${g3req}.every((id) => globalThis.__sdTap.replies.has(id))`) ? await evalJson(`${g3req}.filter((id) => globalThis.__sdTap.replies.get(id)).length`) : null;
    check("SD-G3 (setup) the server answers the write from this drag and saves it", g3ok != null && await waitDisk(() => myActs().length === n0 + g3ok),
      { requests: g3req, ok: g3ok, acts: myActs().slice(n0).map((x) => x.e.body?.args) });
    n0 = myActs().length; seen.length = 0;
    const g4 = await evalJson(`(() => { const c = globalThis.__gizmo().controls, tap = globalThis.__sdTap, k0 = tap.out.length; c.dispatchEvent({ type: 'dragging-changed', value: true });
      c.object.scale.multiplyScalar(NaN); c.dispatchEvent({ type: 'objectChange' }); ${release};
      const sent = tap.out.slice(k0); return { k: tap.out.length, ends: sent.filter((m) => m.type === 'drag' && m.end).length, requests: sent.filter((m) => m.type === 'request') }; })()`);
    const g4writes = (g4?.requests ?? []).filter(writing).map((m: any) => m.verb);
    // "writes nothing", read where the write would leave: the release sent no write (the tap was live: it saw the
    // release's own end sample), and none is on disk
    check("SD-G4 a drag that can't be written (a size that isn't a number) ends with Bob and this viewer back at ×1.5, and writes nothing",
      await waitDisk(() => lastOf()?.end === true && Math.abs(lastOf().scale?.[0] - 1.5) < 1e-3) && Math.abs((await sx()) - 1.5) < 1e-3 && g4?.ends === 1 && g4writes.length === 0 && myActs().length === n0,
      { last: lastOf(), here: await sx(), ends: g4?.ends, writes: g4writes, acts: myActs().slice(n0).map((x) => x.e.body?.args) });

    // SD-M: the mesh drag. The box alone is in this viewer's view for it (myview.js isolate: the others aren't drawn or
    // clickable, so the press can land only on the box), at a point on its mesh, on the canvas, with no gizmo handle hot
    await evalJson(`Promise.all([import('/lib/edit/myview.js'), import('/lib/world.js')]).then(([v, w]) => (v.setIsolate(['${box}'], () => null, [...w.entities.keys()]), true))`);
    check("SD (setup) the view holds still for 5 frames before the press is aimed", await still());
    const cands = await evalJson(`Promise.all([import('/lib/core.js'), import('/lib/world.js')]).then(([c, w]) => { const T = c.THREE, o = w.entities.get('${box}');
      const b = new T.Box3().setFromObject(o), out = [], rc = new T.Raycaster(), targets = [o];
      for (const u of [0.15, 0.85, 0.3, 0.7]) for (const v of [0.2, 0.8, 0.5]) {
        const p = new T.Vector3(b.min.x + (b.max.x - b.min.x) * u, b.min.y + (b.max.y - b.min.y) * v, b.min.z + (b.max.z - b.min.z) * (1 - u)).project(c.camera);
        rc.setFromCamera(new T.Vector2(p.x, p.y), c.camera); const h = rc.intersectObjects(targets, true)[0]; let r = h?.object; while (r && !r.userData.entityId) r = r.parent;
        const x = Math.round((p.x + 1) / 2 * innerWidth), y = Math.round((1 - p.y) / 2 * innerHeight);
        if (r?.userData.entityId === '${box}' && document.elementFromPoint(x, y) === c.canvas) out.push({ x, y }); }
      return out; })`) ?? [];
    let at: any = null;
    for (const p of cands) { await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...p }); await frame(); await frame();
      if (!(await evalJson(`globalThis.__gizmo?.().controls?.axis ?? null`))) { at = p; break; } }
    check("SD (setup) a point on the box clear of the gizmo's handles", !!at, { cands });
    const g4late = await evalJson(`globalThis.__sdTap.out.slice(${g4?.k ?? 0}).filter((m) => m.type === 'request')`);
    check("SD-G4 the refused drag still sends no write when the mesh drag starts", g4 != null && Array.isArray(g4late) && !g4late.some(writing), (g4late ?? []).map((m: any) => m.verb));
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
    await evalJson(`(globalThis.__sdTap?.off(), true)`);
    // off WITH every id, as the product's own turn-off does (layout.js): without them only the kept box is re-shown
    await evalJson(`Promise.all([import('/lib/edit/myview.js'), import('/lib/world.js')]).then(([v, w]) => (v.setIsolate(null, () => null, [...w.entities.keys()]), true))`);
    check("SD (teardown) the isolate is off: nothing is left hidden in this view", await waitFor(`import('/lib/world.js').then((m) => [...m.entities.values()].every((o) => !o || o.visible))`, 3000),
      await evalJson(`import('/lib/world.js').then((m) => [...m.entities].filter(([, o]) => o && !o.visible).map(([id]) => id))`));
    await page(`(await import('/lib/edit/build.js')).setTool('move'); return true;`);
  }

  // ---- GH6 (#378 review r3): the click that places the thing in hand doesn't drop a picture pick still uploading; on
  // main it lands in hand after the click. The file picker and /upload are stood in for; the upload answers when told.
  { await page(`const b = await import('/lib/edit/build.js'); await b.holdGhost('${CRATE}', 'crate'); return b.hasGhost();`);
    await waitFor(`import('/lib/edit/build.js').then((m) => m.hasGhost())`);
    await page(`const g = globalThis, b = await import('/lib/edit/build.js'), click0 = HTMLInputElement.prototype.click, fetch0 = g.fetch; g.__gh6 = { sent: false };
      HTMLInputElement.prototype.click = function () { if (this.type !== 'file') return click0.call(this); HTMLInputElement.prototype.click = click0;
        const dt = new DataTransfer(); dt.items.add(new File([new Uint8Array(8)], 'gh6.png', { type: 'image/png' })); this.files = dt.files; setTimeout(() => this.onchange?.(), 0); };
      g.fetch = (u, o) => { if (!String(u).startsWith('/upload?')) return fetch0(u, o); g.fetch = fetch0; g.__gh6.sent = true;
        return new Promise((r) => { g.__gh6.land = () => r(new Response(JSON.stringify({ path: 'store/images/gh6.png' }), { status: 200, headers: { 'content-type': 'application/json' } })); }); };
      g.__gh6.pick = b.holdPicture(); return true;`);
    const sent = await waitFor(`globalThis.__gh6?.sent === true`);
    const n0 = myActs().length;
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: SX - 60, y: SY + 60 });
    await evalJson(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);   // the aim follows the pointer
    await evalJson(`import('/lib/core.js').then((m) => (m.canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: ${SX - 60}, clientY: ${SY + 60} })), true))`);
    const placed = await waitDisk(() => myActs().length === n0 + 1 && myActs().at(-1).e.verb === "create");
    await evalJson(`(globalThis.__gh6.land?.(), globalThis.__gh6.pick.then(() => true))`);
    const lib = await evalJson(`import('/lib/edit/build.js').then((m) => m.ghostPose()?.lib ?? null)`);
    check("GH6 a click that places the thing in hand keeps a picture pick still uploading: the picture is in hand once it lands",
      sent && placed && lib === "@picture:store/images/gh6.png", { sent, placed, lib });
    await page(`(await import('/lib/edit/build.js')).cancelGhost(); return true;`);
  }

  // ---- SC: a new script from the Inspector ----
  { const thing = ghThing;
    await page(`(await import('/lib/scenegraph.js')).sceneSelect('${thing}'); return true;`);
    const btn = `[...document.querySelectorAll('[data-frame="inspector"] button')].find((b) => /Add Script/.test(b.textContent))`;
    const inspectorShowsThing = `Promise.all([import('/lib/scenegraph.js'), import('/lib/state.js'), import('/shared/thingref.js')]).then(([g, s, t]) => g.sceneSelected() === '${thing}'
      && document.querySelector('[data-frame="inspector"] .sp-handle')?.textContent.trim() === '#' + t.handleOf('${thing}', Object.keys(s.state.st.entities).filter((k) => k !== '@world')))`;
    check("SC1 the Inspector offers 'Add Script…' on the selected thing", await waitFor(`${inspectorShowsThing}.then((shown) => shown && !!(${btn}) && !(${btn}).disabled)`), await evalJson(`[...document.querySelectorAll('[data-frame="inspector"] button')].map((b) => b.textContent).slice(0, 30)`));
    await evalJson(`(${btn})?.click(), true`);
    const cardOpened = await waitFor(`!!document.querySelector('#script-new .sn-src') && /world\\.on\\("use"/.test(document.querySelector('#script-new .sn-src').value)`);
    check("SC2 …it opens the card, a template that runs as it stands already in it", cardOpened);
    const n0 = myActs().length;
    await evalJson(`(() => { const n = document.querySelector('#script-new .sn-name'); if (!n) return false; n.value = 'Greeter'; document.querySelector('#script-new .sn-ok').click(); return true; })()`);
    const made = await waitDisk(() => myActs().length === n0 + 1);
    const b = myActs().at(-1)?.e; const ops = b?.body?.args?.requests ?? [];
    check("SC3 Create: ONE act, script:greeter + its use reaction on the crate (the upload isn't an act)", made && b.verb === "batch" && ops.some((o: any) => o.args?.component === "script:greeter") && ops.some((o: any) => o.args?.component === "reactions") && ops.every((o: any) => o.args?.id === thing),
      { acts: myActs().slice(n0).map((x) => x.e.verb), refused: await evalJson(`__refused.map((r) => r.text)`), card: await evalJson(`document.querySelector('#script-new .sn-err')?.textContent ?? null`) });
    check("SC4 …and the card closes", cardOpened && await waitFor(`!document.querySelector('#script-new')`));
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
