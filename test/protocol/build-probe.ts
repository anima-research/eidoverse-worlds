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
//   MM  a mesh drag of one of several selected things moves them all as ONE act (one Ctrl+Z), planar: over a floor, a
//       box on a selected table and a crate stepping off a platform keep their heights, and so do the things with them;
//       a thing drawn off its carrier stays out of the batch; a tool switch after the press doesn't change the drag (nor
//       make a select press one); the pivot tool's drag moves only the one thing; a Shift drag stops at the first member's
//       ground, and a member already below its ground, leading or following, doesn't lift the lot; a switch to the pivot
//       tool mid-way through a gizmo drag doesn't take it over (it stays a move); a refused group release puts every member
//       back and leaves no claim open; a lock question cancelled after a newer drag began puts back only what that newer
//       drag doesn't hold; an undo, a deselect or a selection change mid-drag (mesh or gizmo) cancels it as Esc does, then
//       goes ahead, and the gizmo's drag holds its things against a late refusal as the mesh drag does; a
//       group of 17 refuses to arm (the cap, 16), and a group of 16 lands with every claim ended; a gizmo release the lead
//       can't write puts back the lead and its followers together; a single-thing gizmo release ends its claim; a newer
//       drag released where it began puts back what it took from an older drag's refusal, and an over-cap gizmo drag holds
//       nothing, so an older refusal puts its thing back (and its hint shows while held); a gizmo release writes a follower whose object was
//       swapped mid-drag where the drag put it; a follower whose object goes away mid-drag makes either release write
//       nothing (MM34); a pivot-tool drag holds nothing against an older lock question and writes the pivot it was given
//       (MM30), and a press after a tool key mid-drag drags the new tool's seat (MM39); a gizmo drag held still keeps
//       relaying (MM31); a selection change before the travel drops the press, as does a dropped follower and a changed
//       Shift-press group, shrunk or grown (MM32, MM36, MM40, MM42), while an unchanged one drags (MM41); a planar group
//       drag goes no further than 20 m (MM33); a press whose ray misses the plane takes hold once a ray meets it within that
//       reach, moving nothing there (MM12), and not where a ray meets it beyond reach (MM35); a press on a large thing's end
//       far from its origin takes hold at once (MM37), and a grazing press past a tall thing doesn't (MM38); a drag that
//       left a selected thing out still says so beside its keys after a flash would have expired, mesh and gizmo (MM43, MM44);
//       a redo mid-drag cancels it as an undo does, mesh and gizmo (MM45), and so does a transform reset (MM51); the mesh release poses its followers once more before it
//       writes them, moved, turned or sized (MM46); an over-cap gizmo drag whose handle moves puts nothing back (MM47); a channel
//       scrub holds its thing against an older refusal and gives it back on every exit that writes nothing (MM48), a run's too (MM49);
//       after a run that wrote (refused or taken) or another edit of the box, the next scrub starts afresh from the log (MM49b–d);
//       a run mixing lanes ends both on Esc (MM49e), and leaving build mode ends a scrub (MM49f); Winifred's trace, a panel edit
//       refused late while a group the gizmo moves holds its lead, writes what the screen showed (MM50); an older move refused
//       mid mesh-scrub puts back the move, not the scrubbed geometry (MM52), and so does a cancelled gizmo drag's hold (MM53); a gizmo press that never moves writes nothing over an older
//       refused preview (MM80), nor does one whose objectChange leaves the pose as it was (MM84, MM85); a thing grabbed with a selected ancestor
//       moves that ancestor, which carries it, whichever was selected first, by a mesh drag or a gizmo turn (MM69–MM71); a click that
//       doesn't travel still selects, or Shift-toggles, the pressed thing (MM72, MM73), and leaves a selection made before its release (MM81); the
//       primary stays the pressed thing through such a press and drag, never the ancestor (MM74, MM75); a gizmo move does as its turn (MM76); the gizmo's lead is held
//       from demotion (MM77); a mesh rotate led by the ancestor turns it (MM78), and Esc puts it back (MM79); a gizmo turn of two things
//       in world axes turns them as one about their shared centre, for Bob too (MM86), and with individual origins picked from the
//       rotate tool's right-click menu (MM87) each turns in place (MM88)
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
import { pageWaiter, tryUntil, until, pause, WAIT_SCALE } from "../gate/wait.ts";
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
// a lock question's card counts no press in its first moment once confirmcenter.js has ARM_MS (#359): it wears data-armed
// when a press can answer it, and a person's press comes then. A client without the rule answers a press at once.
// Throws with the row's name: a card that never arms must not fail one step later as a vaguer "the press did nothing"
const cardArmed = (row: string) => until(`${row}: the lock question's card arms (a press can answer it)`, () => evalJson(`import('/lib/edit/confirmcenter.js').then((m) => !('ARM_MS' in m) || document.querySelector('#confirm-center')?.dataset.armed !== undefined)`), { ms: 8000 });
const waitDisk = async (pred: () => boolean, ms = 8000) => { const t0 = Date.now(); ms *= WAIT_SCALE; while (Date.now() - t0 < ms) { try { if (pred()) return true; } catch { /* mid-write */ } await sleep(100); } return false; };
const key = (code: string, mods: any = {}) => { const m = Object.entries(mods).map(([k, v]) => `${k}: ${v}`).join(", ");
  return evalJson(`dispatchEvent(new KeyboardEvent('keydown', { code: '${code}', key: '${code}', bubbles: true, ${m} })), dispatchEvent(new KeyboardEvent('keyup', { code: '${code}', key: '${code}', bubbles: true, ${m} })), true`); };
const page = (js: string) => evalJson(`(async () => { ${js} })()`);
const SX = 760, SY = 470;   // the viewport point GH aims at (client-check's place point: the ground in view); ST's H is the view's centre and its wall presses are projected (aimPx)

try {
  const bob = new WebSocket(BASE.replace("http", "ws") + "/ws"); const replies = new Map(); let rn = 0; let BOB = "";
  const fenceSeen: string[] = [], fenceSent = new Map<string, number>();   // caughtUp's fence notes (typing, state 'tool'): who bob saw send one; how many each page id sent
  const bobDrags: any[] = [];   // the live drags bob is shown (MM15–MM21: which samples end a claim, which put a thing back)
  bob.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); if (m.type === "reply") replies.get(m.id)?.(m.reply); if (m.type === "snapshot" && m.actor) BOB = m.actor; if (m.type === "drag") bobDrags.push(m); if (m.type === "typing" && m.state === "tool") fenceSeen.push(m.id); };
  await new Promise((r, j) => { bob.onopen = r; bob.onerror = j; });
  const bobReq = (verb: string, args: any) => new Promise<any>((res) => { const id = `b${++rn}`; replies.set(id, res); bob.send(JSON.stringify({ type: "request", id, verb, args })); setTimeout(() => res({ ok: false, refused: { code: "timeout" } }), 6000); });
  // everything the page has sent so far has landed: its requests on the record (the authority runs one connection's requests
  // in order and fsyncs before it answers, so a read's reply comes after every earlier write is on disk), and its drag samples
  // at bob (one socket each way, relayed in order: a typing note sent after them reaches bob after them). This is what the
  // MM rows waited for with a fixed sleep: a put-back's or a release's last samples, or a write that should never come.
  const caughtUp = async () => {
    // the read must be RUN to prove anything: a rate-cap or read-meter refusal, or an offline/timeout answer, skips the queue
    const r = await page(`return await (await import('/lib/net.js')).sendRequest('inspect', { id: 'mm-box' });`);
    if (!r?.ok) throw new Error(`caughtUp: the fence's read was refused (${r?.refused?.code})`);
    // the note: state 'tool' (server/messages.ts relays ear/think/tool/mic; the client's own senders use none or 'mic'), counted
    // only from the page's id, so a composing or mic note never closes a fence
    const me = await evalJson(`import('/lib/net.js').then((m) => m.net.myId)`);
    const n = (fenceSent.get(me) ?? 0) + 1; fenceSent.set(me, n);
    await page(`(await import('/lib/net.js')).sendTyping(null, 'tool'); return true;`);
    await until("bob has every sample the page sent (the fence's typing note reached him)", () => fenceSeen.filter((id) => id === me).length >= n);   // throws: a fence that never closes must not pass a "nothing arrived" row
  };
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

    // SD-G: the gizmo's scale drag
    let n0 = myActs().length; seen.length = 0;
    await evalJson(`(() => { const c = globalThis.__gizmo().controls; c.dispatchEvent({ type: 'dragging-changed', value: true }); c.object.scale.multiplyScalar(1.5); c.dispatchEvent({ type: 'objectChange' }); return true; })()`);
    check("SD-G1 the gizmo's scale drag streams the size to the others (Bob sees ×1.5 before the release)",
      await waitDisk(() => seen.some((m) => m.id === box && !m.end && Array.isArray(m.scale) && Math.abs(m.scale[0] - 1.5) < 1e-3), 3000), seen.slice(-2));
    await evalJson(`(() => { globalThis.__gizmo().controls.dispatchEvent({ type: 'dragging-changed', value: false }); return true; })()`);
    check("SD-G2 …its release is ONE set of the box's transform", await waitDisk(() => myActs().length === n0 + 1 && myActs().at(-1).e.verb === "set" && myActs().at(-1).e.body?.args?.id === box), myActs().slice(n0).map((x) => x.e.body?.args));
    const logged = () => evalJson(`import('/lib/edit/inspect.js').then((m) => [].concat(m.foldRecord('${box}')?.scale ?? null)[0])`);
    check("SD-G3 (setup) this viewer has folded the ×1.5", await waitFor(`import('/lib/edit/inspect.js').then((m) => Math.abs([].concat(m.foldRecord('${box}')?.scale)[0] - 1.5) < 1e-3)`), await logged());
    n0 = myActs().length; seen.length = 0;
    await evalJson(`(() => { const c = globalThis.__gizmo().controls; c.dispatchEvent({ type: 'dragging-changed', value: true });
      c.object.scale.multiplyScalar(1.5); c.dispatchEvent({ type: 'objectChange' }); c.object.scale.divideScalar(1.5); c.dispatchEvent({ type: 'objectChange' });
      c.dispatchEvent({ type: 'dragging-changed', value: false }); return true; })()`);
    const lastOf = () => seen.filter((m) => m.id === box).at(-1);
    check("SD-G3 (setup) Bob saw the mid-drag ×2.25", await waitDisk(() => seen.some((m) => m.id === box && Math.abs(m.scale?.[0] - 2.25) < 1e-3), 3000), seen.slice(-2));
    check("SD-G3 a drag back to the logged size inside the 66 ms throttle ends with Bob at ×1.5 (the release's own sample: setting the unchanged transform repaints nothing)",
      await waitDisk(() => lastOf()?.end === true && Math.abs(lastOf().scale?.[0] - 1.5) < 1e-3, 3000), { last: lastOf(), acts: myActs().slice(n0).map((x) => x.e.body?.args) });
    n0 = myActs().length; seen.length = 0;
    await evalJson(`(() => { const c = globalThis.__gizmo().controls; c.dispatchEvent({ type: 'dragging-changed', value: true });
      c.object.scale.multiplyScalar(NaN); c.dispatchEvent({ type: 'objectChange' }); c.dispatchEvent({ type: 'dragging-changed', value: false }); return true; })()`);
    check("SD-G4 a drag that can't be written (a size that isn't a number) ends with Bob and this viewer back at ×1.5, and writes nothing",
      await waitDisk(() => lastOf()?.end === true && Math.abs(lastOf().scale?.[0] - 1.5) < 1e-3, 3000) && Math.abs((await sx()) - 1.5) < 1e-3 && myActs().length === n0,
      { last: lastOf(), here: await sx(), acts: myActs().slice(n0).map((x) => x.e.body?.args) });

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
  // ---- MM: the selection follows a mesh drag (edit/multimove.js) ----
  // a furnished corner off to the side of what the earlier sections built: a floor slab, a table on it with a box on the
  // table, a platform with a crate on it, a chair on the floor; a cart further off carries a kid
  { NAMES.push("mm-floor", "mm-tbl", "mm-box", "mm-plat", "mm-crate", "mm-chair", "mm-post", "mm-sign", "mm-cart", "mm-kid");
    const camNow = () => evalJson(`import('/lib/core.js').then((c) => { c.camera.updateMatrixWorld(); return c.camera.matrixWorld.elements.map((v) => +v.toFixed(4)).join(); })`);
    // the view holds still: five samples in a row, each two frames after the last, see the same camera (polls alone can
    // land between frames on a slow page and read one matrix twice)
    const settle = async () => { let last = await camNow(), same = 0;
      return !!(await tryUntil("the view holds still", async () => { await frames(2); const now = await camNow(); same = now === last ? same + 1 : 0; last = now; return same >= 5 || null; }, { ms: 12000, step: 200 })); };
    const frames = (n: number) => evalJson(`new Promise((r) => { let k = ${n}; const f = () => (--k ? requestAnimationFrame(f) : r(true)); requestAnimationFrame(f); })`);
    await settle();
    const G = await evalJson(`import('/lib/core.js').then((c) => { const T = c.THREE, f = c.camera.getWorldDirection(new T.Vector3()); f.y = 0; f.normalize(); const o = c.camera.getWorldPosition(new T.Vector3());
      return [o.x + f.x * 8 - f.z * 12, o.z + f.z * 8 + f.x * 12]; })`);   // 8 m ahead, 12 m to the right
    const mk = (id: string, p: number[], sc: number[], extra: any = {}) => page(`const m = await import('/lib/net.js'); return (await m.sendRequest('create', { id: '${id}', model: '${CRATE}', components: { transform: { pos: ${JSON.stringify(p)}, q: [0, 0, 0, 1], scale: ${JSON.stringify(sc)} }, ...${JSON.stringify(extra)} } })).ok;`);
    const drawn = (id: string) => waitFor(`import('/lib/world.js').then((m) => { const o = m.entities.get('${id}'); return !!o && o.children.length > 0; })`, 12000);
    const topOf = (id: string) => evalJson(`Promise.all([import('/lib/core.js'), import('/lib/world.js')]).then(([c, w]) => { const b = new c.THREE.Box3().setFromObject(w.entities.get('${id}')); return b.isEmpty() ? null : b.max.y; })`);
    const place = async (id: string, p: number[], sc: number[], extra: any = {}) => { const ok = await mk(id, p, sc, extra); NODE.set(id, await evalJson(`'${id}'`)); return ok && await drawn(id); };
    const [sx, sz] = G;
    let ok = await place("mm-floor", [sx, 0, sz], [4, 0.04, 4]);
    const fy = await tryUntil("the floor has its size", () => topOf("mm-floor"));
    ok = ok && !!fy && await place("mm-tbl", [sx - 2.5, fy, sz], [1, 0.5, 1]) && await place("mm-plat", [sx + 2, fy, sz], [0.6, 0.3, 0.6]) && await place("mm-chair", [sx, fy, sz + 1.8], [0.3, 0.3, 0.3]);
    const ty = await tryUntil("the table has its size", () => topOf("mm-tbl")), py = await tryUntil("the platform has its size", () => topOf("mm-plat"));
    ok = ok && !!ty && !!py && await place("mm-box", [sx - 2.5, ty, sz], [0.4, 0.4, 0.4]) && await place("mm-crate", [sx + 2, py, sz], [0.3, 0.3, 0.3])
      && await place("mm-post", [sx + 4, -0.3, sz - 4.5], [0.2, 0.5, 0.2]) && await place("mm-sign", [sx + 5.5, 0, sz - 4.5], [0.3, 0.3, 0.3])
      && await place("mm-cart", [sx, 0, sz - 7], [0.5, 0.5, 0.5]) && await place("mm-kid", [sx, 0, sz - 7], [1, 1, 1], { parent: { to: "mm-cart", order: "a0" } });
    check("MM (setup) a floor with a table (a box on it), a platform (a crate on it) and a chair; a post sunk 0.3 m and a sign; a cart with a kid further off", ok, { G, fy, ty, py });
    const frame = async (id: string, r: number) => { await page(`const { THREE } = await import('/lib/core.js'); const w = await import('/lib/world.js'); const C = await import('/lib/player/controller.js');
      const b = new THREE.Box3().setFromObject(w.entities.get('${id}')); C.setCamPitch(1); return C.frameOn(b.getCenter(new THREE.Vector3()), ${r});`); await frames(2); await settle(); };
    // a press pixel ON `lead` whose ray, past it, meets the top of `under` (any, with no `under`) (where an aim that doesn't skip `under` lands)
    await evalJson(`Promise.all([import('/lib/core.js'), import('/lib/world.js')]).then(([c, w]) => { const T = c.THREE;
      const inside = (o, r) => { for (let q = o; q; q = q.parent) if (q === r) return true; return false; };
      globalThis.__mmHit = (x, y, lead, under) => { const rc = new T.Raycaster(); rc.setFromCamera(new T.Vector2(x / innerWidth * 2 - 1, -(y / innerHeight) * 2 + 1), c.camera);
        const hs = rc.intersectObjects([...w.entities.values()].filter(Boolean), true), L = w.entities.get(lead), U = w.entities.get(under);
        const past = hs.find((h) => !inside(h.object, L)), up = !!past?.face && past.face.normal.clone().transformDirection(past.object.matrixWorld).y > 0.6;
        return { onLead: !!hs[0] && inside(hs[0].object, L), onTop: !U || (!!past && inside(past.object, U) && up) }; };
      globalThis.__mmPress = (lead, under) => { const b = new T.Box3().setFromObject(w.entities.get(lead)), xs = [], ys = [];
        for (const cx of [b.min.x, b.max.x]) for (const cy of [b.min.y, b.max.y]) for (const cz of [b.min.z, b.max.z]) { const s = new T.Vector3(cx, cy, cz).project(c.camera); xs.push((s.x + 1) / 2 * innerWidth); ys.push((1 - s.y) / 2 * innerHeight); }
        const mx = Math.round((Math.min(...xs) + Math.max(...xs)) / 2), my = Math.round((Math.min(...ys) + Math.max(...ys)) / 2);
        for (let r = 0; r < 40; r += 2) for (const [dx, dy] of [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r]]) { const h = __mmHit(mx + dx, my + dy, lead, under); if (h.onLead && h.onTop) return [mx + dx, my + dy]; }
        return null; };
      globalThis.__mmPx = (p) => { const s = new T.Vector3(...p).project(c.camera); return [Math.round((s.x + 1) / 2 * innerWidth), Math.round((1 - s.y) / 2 * innerHeight)]; };
      return true; })`);
    const pose = (n: string) => disk().entities[NODE.get(n)]?.c.transform?.pos;
    // what the status line at the bottom shows now: whose claim wins (ui.js statusShown) and its text
    const statusLine = () => evalJson(`import('/lib/ui/ui.js').then((u) => ({ shown: u.statusShown(), text: document.getElementById('hintbar')?.textContent ?? null }))`);
    // every text the status line shows from now until barSaw(), recorded as it changes (MM20's observer): a timed line (2.2 s, 2.6 s)
    // is read from its own appearance, not from the bar after waits that can outlast it (Winifred, review of 1ca0564a5, `13`)
    const watchBar = () => page(`const b = document.getElementById('hintbar'); globalThis.__barSeen = []; globalThis.__barObs?.disconnect();
      globalThis.__barObs = new MutationObserver(() => __barSeen.push(b.textContent)); __barObs.observe(b, { subtree: true, childList: true, characterData: true }); return true;`);
    const barSaw = (): Promise<string[]> => evalJson(`(globalThis.__barObs.disconnect(), __barSeen)`);
    const near = (a: any, b: any, e = 0.01) => !!a && !!b && a.every((v: number, i: number) => Math.abs(v - b[i]) < e);
    const dxz = (a: number[], b: number[]) => [a[0] - b[0], a[2] - b[2]];
    const sameMove = (a0: number[], a1: number[], b0: number[], b1: number[]) => { const [p, q] = [dxz(a1, a0), dxz(b1, b0)]; return Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.01 && Math.hypot(...p) > 0.05; };
    // press, travel past the slop, move to `to` (`mid` runs mid-drag), release; returns the drag as the page had it once armed
    const gesture = async (at: number[], to: number[], mid?: () => Promise<any>, opt: { shift?: boolean, preArm?: () => Promise<any>, arms?: boolean } = {}) => {
      await evalJson(`import('/lib/core.js').then((m) => (m.canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, shiftKey: ${!!opt.shift}, clientX: ${at[0]}, clientY: ${at[1]} })), true))`);
      if (opt.preArm) await opt.preArm();
      await evalJson(`(dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: ${at[0] + 6}, clientY: ${at[1]} })), true)`);
      await waitFor(`globalThis.__buildDrag?.()?.armed === true`, opt.arms === false ? 1500 : undefined); await frames(3);
      const drag = await evalJson(`globalThis.__buildDrag?.()`);
      const half = [Math.round((at[0] + to[0]) / 2), Math.round((at[1] + to[1]) / 2)];
      await evalJson(`(dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: ${half[0]}, clientY: ${half[1]} })), true)`); await frames(3);
      if (mid) { await mid(); await frames(3); }
      await evalJson(`(dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: ${to[0]}, clientY: ${to[1]} })), true)`); await frames(3);
      await evalJson(`(dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: ${to[0]}, clientY: ${to[1]} })), true)`);
      return drag; };
    const actsSince = (n0: number) => myActs().slice(n0).map((x) => [x.e.verb, x.e.body?.args?.id ?? x.e.body?.args?.requests?.map((r: any) => r.args?.id)]);
    const undo = async () => { await waitFor(`globalThis.__editWrites().undo.at(-1) === ${myActs().at(-1)?.seq}`); await key("KeyZ", { ctrlKey: true }); };
    // the page has applied the log through its last entry on disk (an undo's echo included). onRecord gives up after 8 s and says
    // so only by its return: a page that lags an undo's echo past that let MM9 press on a stale start, refused as changed, with
    // nothing moved and nothing written (CI Windows at 9785e70c8; reproduced by holding the page's messages 12 s). This one throws
    const pageHasLog = (row: string) => { const last = entries().length - 1; return until(`${row}: the page has applied the log through seq ${last}`, () => evalJson(`import('/lib/net.js').then((m) => m.replica.seq >= ${last})`), { ms: 30000 }); };
    const onRecord = (n: string) => waitFor(`import('/lib/net.js').then((m) => JSON.stringify(m.replica.st.entities['${n}']?.c?.transform?.pos ?? null) === ${JSON.stringify(JSON.stringify(pose(n) ?? null))})`);

    await frame("mm-tbl", 1.5);
    const at = await evalJson(`__mmPress('mm-box', 'mm-tbl')`), to = at ? [at[0] + 30, at[1] + 10] : null;
    check("MM (setup) a press point on the box whose ray past it meets the table's top", !!at, { at });
    if (at && to) {
      // the cart's kid is drawn off its carrier (as a part socket's occupant is, under the part's node): it can't take a move
      await page(`const { scene } = await import('/lib/core.js'); const w = await import('/lib/world.js'); scene.attach(w.entities.get('mm-kid')); return true;`);
      await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-tbl', 'mm-box', 'mm-kid']); return true;`);
      const T0 = pose("mm-tbl"), B0 = pose("mm-box"), K0 = pose("mm-kid"); let n0 = myActs().length;
      const sel0 = await evalJson(`import('/lib/edit/selection.js').then((m) => m.selection().ids)`);
      // held past the 3.5 s a flash lasts: the status line must still say a selected thing was left out (bot #352 r5 `1`)
      let held: any = null;
      const drag = await gesture(at, to, async () => { await pause("the drag held past a flash's 3.5 s: the elapsed time is what MM43 tests", 3700); held = await statusLine(); });
      check("MM0 (precondition) the kid is in the selection, and the drag considered it and left it out", sel0?.includes(NODE.get("mm-kid")) && drag?.skipped === 1 && !drag?.follow?.includes(NODE.get("mm-kid")) && drag?.follow?.includes(NODE.get("mm-tbl")), { sel0, drag });
      check("MM43 a mesh drag held 3.7 s with a selected thing left out still says so on the status line, beside the drag's keys", held?.shown === "keys" && /can't move this way/.test(held?.text ?? "") && /Esc/.test(held?.text ?? ""), held);
      const one = await waitDisk(() => myActs().length === n0 + 1);
      const act = myActs().at(-1)?.e; const reqs = act?.verb === "batch" ? act.body.args.requests : [];
      const ids = reqs.map((r: any) => r.args?.id);
      check("MM1 a mesh drag of one of several selected things is ONE act: a batch setting the box's and the table's transforms",
        one && act?.verb === "batch" && reqs.length === 2 && ids.includes(NODE.get("mm-box")) && ids.includes(NODE.get("mm-tbl")) && reqs.every((r: any) => r.verb === "set" && r.args.component === "transform"),
        { acts: actsSince(n0), refused: await evalJson(`__refused.map((r) => r.text)`) });
      await waitDisk(() => JSON.stringify(pose("mm-tbl")) !== JSON.stringify(T0));
      const T1 = pose("mm-tbl"), B1 = pose("mm-box");
      check("MM2 (precondition) …the box ended over the floor", !!B1 && Math.abs(B1[0] - sx) < 5 && Math.abs(B1[2] - sz) < 3, { B1, floor: [sx, sz] });
      check("MM2 …over a floor, the drag is planar: the box keeps its height and the table slides level with it (neither drops to the floor nor sinks)",
        !!T1 && !!B1 && Math.abs(T1[1] - T0[1]) < 0.01 && Math.abs(B1[1] - B0[1]) < 0.01 && sameMove(T0, T1, B0, B1), { T0, T1, B0, B1, floorTop: fy });
      check("MM3 …the kid drawn off its carrier stayed out (not in the batch, not moved)", !ids.includes(NODE.get("mm-kid")) && JSON.stringify(pose("mm-kid")) === JSON.stringify(K0), { ids, K0, K1: pose("mm-kid") });
      await undo();
      check("MM4 one Ctrl+Z puts the box and the table back", await waitDisk(() => JSON.stringify(pose("mm-tbl")) === JSON.stringify(T0) && JSON.stringify(pose("mm-box")) === JSON.stringify(B0)), { T: pose("mm-tbl"), B: pose("mm-box") });
      await onRecord("mm-tbl"); await onRecord("mm-box"); await frames(3); await settle();

      // a tool key mid-drag: the gesture stays the one the drag armed with (E would rebuild the followers as a turn from their start)
      const at2 = (await evalJson(`__mmPress('mm-box', 'mm-tbl')`)) ?? at;
      await page(`(await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
      n0 = myActs().length;
      await gesture(at2, [at2[0] + 30, at2[1] + 10], () => page(`(await import('/lib/edit/build.js')).setTool('rotate'); return true;`));
      await waitDisk(() => myActs().length === n0 + 1, 4000); await waitDisk(() => JSON.stringify(pose("mm-tbl")) !== JSON.stringify(T0), 3000);
      const T2 = pose("mm-tbl"), B2 = pose("mm-box");
      check("MM7 a switch to rotate mid-drag (setTool, what E calls) doesn't change the gesture: the table still moves with the box, as one act", myActs().length === n0 + 1 && sameMove(T0, T2, B0, B2), { T0, T2, B0, B2, acts: actsSince(n0) });
      await page(`(await import('/lib/edit/build.js')).setTool('move'); return true;`);
      if (myActs().length === n0 + 1) { await undo(); await waitDisk(() => JSON.stringify(pose("mm-tbl")) === JSON.stringify(T0)); }
      await onRecord("mm-tbl"); await onRecord("mm-box"); await frames(3); await settle();

      // the pivot tool moves one thing's pivot, never a group's: its mesh drag moves the pressed thing alone
      const at3 = (await evalJson(`__mmPress('mm-box', 'mm-tbl')`)) ?? at;
      await page(`(await import('/lib/edit/build.js')).setTool('pivot'); (await import('/lib/edit/selection.js')).set(['mm-tbl', 'mm-box']); return true;`);
      n0 = myActs().length;
      await gesture(at3, [at3[0] + 30, at3[1] + 10]);
      await waitDisk(() => myActs().length === n0 + 1, 4000);
      const pa = myActs().slice(n0).map((x) => x.e);
      check("MM5 the pivot tool's mesh drag moves the pressed box alone: one set on it, the table where it is",
        JSON.stringify(pose("mm-tbl")) === JSON.stringify(T0) && pa.length === 1 && pa[0].verb === "set" && pa[0].body?.args?.id === NODE.get("mm-box"), { acts: actsSince(n0), T: pose("mm-tbl") });
      await page(`(await import('/lib/edit/build.js')).setTool('move'); return true;`);
      if (pa.length === 1) { await undo(); await waitDisk(() => JSON.stringify(pose("mm-box")) === JSON.stringify(B0)); await pageHasLog("MM5's undo"); }
      await onRecord("mm-tbl"); await onRecord("mm-box"); await frames(3); await settle();

      // a tool key between the press and the arm: the press's tool decides both the gesture and who follows
      const at5 = (await evalJson(`__mmPress('mm-box', 'mm-tbl')`)) ?? at;
      await page(`(await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
      n0 = myActs().length; await watchBar(); const r5 = await evalJson(`__refused.length`);
      // what the press became (armed, and with whom) and what the status bar said, so a red says which way it failed: no arm, a
      // dropped press or a cancel (CI Windows at 9785e70c8, job 142489567528: nothing moved, nothing written, and nothing more known)
      const d5 = await gesture(at5, [at5[0] + 30, at5[1] + 10], undefined, { preArm: () => page(`(await import('/lib/edit/build.js')).setTool('rotate'); return true;`) });
      await waitDisk(() => myActs().length === n0 + 1, 4000); await waitDisk(() => JSON.stringify(pose("mm-tbl")) !== JSON.stringify(T0), 3000);
      const T5 = pose("mm-tbl"), B5 = pose("mm-box");
      const bar5 = await barSaw();
      check("MM9 a switch to rotate between the press and the arm (setTool) doesn't change the drag: the table still moves with the box", myActs().length === n0 + 1 && sameMove(T0, T5, B0, B5),
        { T0, T5, B0, B5, acts: actsSince(n0), at5, d5, bar: bar5.slice(-4), refused: await evalJson(`__refused.slice(${r5}).map((r) => r.text)`) });
      await page(`(await import('/lib/edit/build.js')).setTool('move'); return true;`);
      if (myActs().length === n0 + 1) { await undo(); await waitDisk(() => JSON.stringify(pose("mm-tbl")) === JSON.stringify(T0)); }
      await onRecord("mm-tbl"); await onRecord("mm-box"); await frames(3); await settle();

      // Shift: the vertical drag of the lot stops at the first member to reach its ground (the table's feet, not the box's)
      const at6 = (await evalJson(`__mmPress('mm-box', 'mm-tbl')`)) ?? at;
      await page(`(await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
      n0 = myActs().length;
      await gesture(at6, [at6[0], at6[1] + 300], undefined, { shift: true });
      await waitDisk(() => myActs().length === n0 + 1, 4000); await waitDisk(() => JSON.stringify(pose("mm-box")) !== JSON.stringify(B0), 3000);
      const T6 = pose("mm-tbl"), B6 = pose("mm-box");
      const g6 = await evalJson(`import('/lib/terrain.js').then((m) => m.heightAt(${T0[0]}, ${T0[2]}))`);
      check("MM10 a Shift drag down of the box stops when the selected table reaches its ground: both drop by the table's clearance",
        myActs().length === n0 + 1 && !!T6 && !!B6 && Math.abs((B0[1] - B6[1]) - (T0[1] - g6)) < 0.01 && Math.abs((T6[1] - T0[1]) - (B6[1] - B0[1])) < 0.01, { T0, T6, B0, B6, ground: g6, acts: actsSince(n0) });
      if (myActs().length === n0 + 1) { await undo(); await waitDisk(() => JSON.stringify(pose("mm-box")) === JSON.stringify(B0)); }
      await onRecord("mm-tbl"); await onRecord("mm-box"); await frames(3);
    }

    // the lead steps off an UNSELECTED platform onto the floor: its surface change is not the followers' (no chair underground)
    await frame("mm-plat", 2.5);
    const at4 = await evalJson(`__mmPress('mm-crate', 'mm-plat')`);
    const to4 = at4 ? await evalJson(`__mmPx([${sx + 2}, ${fy}, ${sz + 2.2}])`) : null;
    check("MM (setup) a press point on the crate over the platform's top, and a floor point off the platform", !!at4 && !!to4, { at4, to4 });
    if (at4 && to4) {
      await page(`(await import('/lib/edit/selection.js')).set(['mm-crate', 'mm-chair']); return true;`);
      const C0 = pose("mm-crate"), H0 = pose("mm-chair"); const n0 = myActs().length;
      await gesture(at4, to4);
      await waitDisk(() => myActs().length === n0 + 1); await waitDisk(() => JSON.stringify(pose("mm-chair")) !== JSON.stringify(H0), 3000);
      const C1 = pose("mm-crate"), H1 = pose("mm-chair");
      check("MM6 dragging the crate off the platform keeps the chair on the floor: the crate keeps its height, the chair slides level with it",
        !!C1 && !!H1 && Math.abs(H1[1] - H0[1]) < 0.01 && Math.abs(C1[1] - C0[1]) < 0.01 && sameMove(H0, H1, C0, C1), { C0, C1, H0, H1, floorTop: fy, acts: actsSince(n0) });
    }

    // a follower already below its ground (a sunk post) goes no lower, but doesn't lift the lot: a small Shift nudge up raises
    // the sign and the post by the nudge alone
    await frame("mm-sign", 1.5);
    const at7 = await evalJson(`__mmPress('mm-sign', null)`);
    check("MM (setup) a press point on the sign", !!at7, { at7 });
    if (at7) {
      await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-sign', 'mm-post']); return true;`);
      const S0 = pose("mm-sign"), P0 = pose("mm-post"); let n0 = myActs().length;
      await gesture(at7, [at7[0], at7[1] - 10], undefined, { shift: true });
      await waitDisk(() => myActs().length === n0 + 1, 4000); await waitDisk(() => JSON.stringify(pose("mm-post")) !== JSON.stringify(P0), 3000);
      const S1 = pose("mm-sign"), P1 = pose("mm-post");
      check("MM11 a Shift nudge up with a sunk post selected raises both by the nudge (well under the post's 0.3 m depth), not to the post's ground",
        myActs().length === n0 + 1 && !!S1 && !!P1 && S1[1] - S0[1] > 0.005 && S1[1] - S0[1] < 0.2 && Math.abs((P1[1] - P0[1]) - (S1[1] - S0[1])) < 0.01, { S0, S1, P0, P1, acts: actsSince(n0) });
      if (myActs().length === n0 + 1) { await undo(); await waitDisk(() => JSON.stringify(pose("mm-post")) === JSON.stringify(P0)); }
      await onRecord("mm-post"); await onRecord("mm-sign"); await frames(3);

      // a press under the select tool picks: a switch to move before the travel doesn't make it a drag
      n0 = myActs().length;
      await page(`(await import('/lib/edit/build.js')).setTool('select'); (await import('/lib/edit/selection.js')).set(['mm-sign', 'mm-post']); return true;`);
      await gesture(at7, [at7[0] + 30, at7[1] + 10], undefined, { arms: false, preArm: () => page(`(await import('/lib/edit/build.js')).setTool('move'); return true;`) });
      await waitDisk(() => myActs().length > n0, 1500);
      check("MM13 a press under select, then a switch to move before the travel: no drag, nothing written", myActs().length === n0 && JSON.stringify(pose("mm-sign")) === JSON.stringify(S0), { acts: actsSince(n0), S0, S: pose("mm-sign") });
      await page(`(await import('/lib/edit/build.js')).setTool('move'); return true;`);
      if (myActs().length > n0) { await undo(); await waitDisk(() => JSON.stringify(pose("mm-sign")) === JSON.stringify(S0)); }
      await onRecord("mm-sign"); await frames(3);
    }

    // the sunk post LEADING a Shift drag: a nudge up raises both by the nudge, not by the post's depth
    await frame("mm-post", 1.5);
    const at8 = await evalJson(`__mmPress('mm-post', null)`);
    check("MM (setup) a press point on the sunk post", !!at8, { at8 });
    if (at8) {
      await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-post', 'mm-sign']); return true;`);
      const S0 = pose("mm-sign"), P0 = pose("mm-post"); const n0 = myActs().length;
      const depth = await evalJson(`import('/lib/terrain.js').then((m) => m.heightAt(${P0[0]}, ${P0[2]}) - ${P0[1]})`);
      await gesture(at8, [at8[0], at8[1] - 10], undefined, { shift: true });
      await waitDisk(() => myActs().length === n0 + 1, 4000); await waitDisk(() => JSON.stringify(pose("mm-sign")) !== JSON.stringify(S0), 3000);
      const S1 = pose("mm-sign"), P1 = pose("mm-post");
      check("MM14 a Shift nudge up led by the sunk post raises both by the nudge (well under its depth), not to its ground",
        myActs().length === n0 + 1 && depth > 0.25 && !!S1 && !!P1 && P1[1] - P0[1] > 0.005 && P1[1] - P0[1] < depth - 0.1 && Math.abs((P1[1] - P0[1]) - (S1[1] - S0[1])) < 0.01, { depth, S0, S1, P0, P1, acts: actsSince(n0) });
      if (myActs().length === n0 + 1) { await undo(); await waitDisk(() => JSON.stringify(pose("mm-post")) === JSON.stringify(P0)); }
    }

    // a refused group release (bob moved the table under the drag: its expect fails) puts EVERY member back where the log has
    // it, writes nothing, and leaves no claim open on anyone else's screen (the put-back samples end the drag)
    await frame("mm-tbl", 1.5);
    const at9 = await evalJson(`__mmPress('mm-box', 'mm-tbl')`);
    check("MM (setup) a press point on the box over the table, again", !!at9, { at9 });
    if (at9) {
      await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
      const TT0 = disk().entities[NODE.get("mm-tbl")].c.transform, B0 = pose("mm-box"), n0 = myActs().length, r0 = await evalJson(`__refused.length`);
      const theirs = { ...TT0, pos: [TT0.pos[0] + 0.5, TT0.pos[1], TT0.pos[2]] };
      let bw: any = null, d0 = 0;
      await gesture(at9, [at9[0] + 30, at9[1] + 10], async () => {
        bw = await bobReq("set", { id: NODE.get("mm-tbl"), component: "transform", value: theirs });
        await waitFor(`import('/lib/net.js').then((m) => JSON.stringify(m.replica.st.entities['mm-tbl']?.c?.transform?.pos) === ${JSON.stringify(JSON.stringify(theirs.pos))})`);
        d0 = bobDrags.length; });
      const refused = await waitFor(`__refused.length > ${r0}`, 6000); await caughtUp();
      const why = await evalJson(`__refused.slice(${r0}).map((r) => r.refused?.code)`);
      const local = await evalJson(`import('/lib/world.js').then((m) => ['mm-box', 'mm-tbl'].map((n) => m.entities.get(n).position.toArray()))`);
      check("MM15 (setup) bob moves the table during the drag, and the release is refused for it (changed)", bw?.ok && refused && why?.includes("changed"), { bw: bw?.refused, why });
      check("MM15 a refused group release writes nothing and puts every member back where the log has it: the box where it was, the table where bob put it",
        myActs().length === n0 && near(pose("mm-box"), B0) && near(pose("mm-tbl"), theirs.pos) && near(local?.[0], B0) && near(local?.[1], theirs.pos), { local, B0, theirs: theirs.pos, disk: [pose("mm-box"), pose("mm-tbl")], acts: actsSince(n0) });
      const last = Object.fromEntries(["mm-box", "mm-tbl"].map((n) => [n, bobDrags.slice(d0).filter((m) => m.id === NODE.get(n)).at(-1) ?? null]));
      check("MM15 …and the put-back reopens no claim: the last sample bob saw of each member ends the drag, at the log's pose",
        Object.values(last).every((m: any) => m?.end === true) && near(last["mm-box"]?.pos, B0) && near(last["mm-tbl"]?.pos, theirs.pos), last);
      await bobReq("set", { id: NODE.get("mm-tbl"), component: "transform", value: TT0 }); await onRecord("mm-tbl"); await frames(3); await settle();
    }

    // a lock question still open when a newer drag of the box begins: cancelling it puts back the table (the old drag's alone),
    // never the box the newer drag now holds, here or on anyone else's screen; the newer drag's release writes the box
    const at10 = await evalJson(`__mmPress('mm-box', 'mm-tbl')`);
    check("MM (setup) a press point on the box over the table, once more", !!at10, { at10 });
    if (at10) {
      const lk = await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('set', { id: 'mm-tbl', component: 'lock', value: true })).ok;`);
      await waitFor(`import('/lib/net.js').then((m) => m.replica.st.entities['mm-tbl']?.c?.lock === true)`);
      await page(`if (!globalThis.__reverts) { globalThis.__reverts = []; (await import('/lib/base.js')).bus.on('pose-revert', (e) => __reverts.push(e.id)); } (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
      const B0 = pose("mm-box"), T0 = pose("mm-tbl"), n0 = myActs().length;
      await gesture(at10, [at10[0] + 30, at10[1] + 10]);
      const asked = await waitFor(`!!document.querySelector('#confirm-center [data-v="cancel"]')`, 6000);
      check("MM16 (setup) the table is locked, and the group release asks the lock question", lk && asked);
      // the newer drag: the box alone, pressed where it is drawn now (the old drag left it moved), held still mid-travel
      await page(`(await import('/lib/edit/selection.js')).set(['mm-box']); return true;`);
      const at11 = (await evalJson(`__mmPress('mm-box', null)`)) ?? at10;
      await evalJson(`import('/lib/core.js').then((m) => (m.canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: ${at11[0]}, clientY: ${at11[1]} })), true))`);
      await evalJson(`(dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: ${at11[0] + 6}, clientY: ${at11[1]} })), true)`);
      const armed = await waitFor(`globalThis.__buildDrag?.()?.armed === true`);
      await evalJson(`(dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: ${at11[0] + 40}, clientY: ${at11[1] + 10} })), true)`); await frames(3);
      const rv0 = await evalJson(`__reverts.length`), d0 = bobDrags.length;
      await cardArmed("MM16");
      await evalJson(`(document.querySelector('#confirm-center [data-v="cancel"]').click(), true)`);
      await frames(3); await caughtUp();
      const reverts = await evalJson(`__reverts.slice(${rv0})`);
      const backs = bobDrags.slice(d0).filter((m) => m.id === NODE.get("mm-box") && near(m.pos, B0));
      check("MM16 the cancelled lock question puts the table back, but not the box the newer drag holds (no put-back of it here, nor to bob)",
        armed && reverts.includes(NODE.get("mm-tbl")) && !reverts.includes(NODE.get("mm-box")) && backs.length === 0, { armed, reverts, backs: backs.length });
      await evalJson(`(dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: ${at11[0] + 40}, clientY: ${at11[1] + 10} })), true)`);
      await waitDisk(() => myActs().length === n0 + 1, 4000); await waitDisk(() => !near(pose("mm-box"), B0), 3000);
      check("MM16 …and the newer drag's release writes the box alone (one act), the table left where the log has it", myActs().length === n0 + 1 && !near(pose("mm-box"), B0) && near(pose("mm-tbl"), T0), { acts: actsSince(n0), B0, B: pose("mm-box"), T0, T: pose("mm-tbl") });
      if (myActs().length === n0 + 1) { await undo(); await waitDisk(() => near(pose("mm-box"), B0)); }
      await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('delete', { id: 'mm-tbl', component: 'lock' })).ok;`);
      await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3); await settle();
    }

    // an undo, a deselect or a selection change mid-drag ends the drag as Esc does (everything it holds goes back where the log
    // has it, the samples end, nothing is written), then the action goes ahead: the drag never outlives its captured lead
    const lastEnds = (names: string[], d0: number) => Object.fromEntries(names.map((n) => [n, bobDrags.slice(d0).filter((m) => m.id === NODE.get(n)).at(-1)?.end === true]));
    const localOf = (names: string[]) => evalJson(`import('/lib/world.js').then((m) => ${JSON.stringify(names)}.map((n) => m.entities.get(n).position.toArray()))`);
    const midCancel = async (label: string, what: () => Promise<any>, extra: (r: any) => boolean = () => true, allowed: (x: any) => boolean = (x) => x.e.verb === "undo") => {
      const atC = await evalJson(`__mmPress('mm-box', 'mm-tbl')`);
      if (!atC) { check(`${label} (setup) a press point on the box over the table`, false); return; }
      await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
      const B0 = pose("mm-box"), T0 = pose("mm-tbl"), H0 = pose("mm-chair"), n0 = myActs().length, d0 = bobDrags.length;
      let during: any = null;
      await gesture(atC, [atC[0] + 30, atC[1] + 10], async () => { await what(); await frames(3); during = await evalJson(`globalThis.__buildDrag?.() ?? null`); });
      await frames(3); await caughtUp();
      const local = await localOf(["mm-box", "mm-tbl", "mm-chair"]), ends = lastEnds(["mm-box", "mm-tbl"], d0);
      const r = { during, local, B0, T0, H0, disk: [pose("mm-box"), pose("mm-tbl"), pose("mm-chair")], ends, acts: actsSince(n0) };
      check(label, during === null && near(local?.[0], B0) && near(local?.[1], T0) && near(local?.[2], H0) && near(pose("mm-box"), B0) && near(pose("mm-tbl"), T0) && near(pose("mm-chair"), H0)
        && myActs().slice(n0).every(allowed) && ends["mm-box"] && ends["mm-tbl"] && extra(r), r);
      await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3); await settle();
    };
    // Ctrl+Z: a known act of mine (a label on the chair) for it to take once the drag is cancelled
    const la = await page(`const W = await import('/lib/edit/writes.js'); const OP = await import('/shared/requests.js'); return (await W.sendOps([OP.set('mm-chair', 'label', 'undo me')], { what: 'label the chair' })).ok;`);
    await waitFor(`globalThis.__editWrites().undo.at(-1) === ${myActs().at(-1)?.seq}`);
    check("MM17 (setup) a label on the chair, my last act", la && disk().entities[NODE.get("mm-chair")]?.c.label === "undo me");
    await midCancel("MM17 Ctrl+Z mid-drag cancels the drag (the box and the table back where the log has them, every sample ended, nothing written for it), then undoes my last act",
      () => key("KeyZ", { ctrlKey: true }), () => true);
    check("MM17 …the undo it carried on with took the chair's label away", await waitDisk(() => !disk().entities[NODE.get("mm-chair")]?.c.label, 4000), disk().entities[NODE.get("mm-chair")]?.c.label);
    await midCancel("MM18 a deselect mid-drag (Edit ▸ deselect) cancels it: everything back, every sample ended, nothing written",
      () => page(`(await import('/lib/edit/build.js')).deselectAll(); return true;`));
    await midCancel("MM19 a selection change mid-drag (the chair selected in the Hierarchy) cancels it: everything back, the chair never dragged, nothing written",
      () => page(`(await import('/lib/edit/selection.js')).set(['mm-chair']); return true;`));

    // the gizmo's drag ends the same way: Ctrl+Z, or a follower dropped from the selection, mid gizmo drag cancels it as Esc
    // does; and a late lock-question cancel leaves the box a newer gizmo drag holds (the generation check, as MM16)
    const gizmoDrag = (lead: string, dx: number) => evalJson(`(() => { const c = globalThis.__gizmo().controls; c.dispatchEvent({ type: 'dragging-changed', value: true });
      return import('/lib/world.js').then((m) => { m.entities.get('${lead}').position.x += ${dx}; c.dispatchEvent({ type: 'objectChange' }); return true; }); })()`);
    const gizmoUp = () => evalJson(`(globalThis.__gizmo().controls.dispatchEvent({ type: 'dragging-changed', value: false }), true)`);
    const gizmoCancel = async (label: string, what: () => Promise<any>, extra: () => Promise<boolean> = async () => true) => {
      await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
      const on = await waitFor(`globalThis.__gizmo?.().attached === 'mm-box'`);
      const B0 = pose("mm-box"), T0 = pose("mm-tbl"), n0 = myActs().length, d0 = bobDrags.length;
      await gizmoDrag("mm-box", 1); await frames(2);
      const mid = await localOf(["mm-box", "mm-tbl"]);
      await what(); await frames(3);
      const local = await localOf(["mm-box", "mm-tbl"]);
      await gizmoUp(); await frames(3); await caughtUp();
      const ends = lastEnds(["mm-box", "mm-tbl"], d0), wrote = myActs().slice(n0).filter((x) => x.e.verb !== "undo");
      const r = { on, mid, local, B0, T0, disk: [pose("mm-box"), pose("mm-tbl")], ends, acts: actsSince(n0) };
      check(label, on && !near(mid?.[1], T0) && near(local?.[0], B0) && near(local?.[1], T0) && near(pose("mm-box"), B0) && near(pose("mm-tbl"), T0) && wrote.length === 0 && ends["mm-box"] && ends["mm-tbl"] && await extra(), r);
      await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3);
    };
    {
      const la2 = await page(`const W = await import('/lib/edit/writes.js'); const OP = await import('/shared/requests.js'); return (await W.sendOps([OP.set('mm-chair', 'label', 'undo me too')], { what: 'label the chair' })).ok;`);
      await waitFor(`globalThis.__editWrites().undo.at(-1) === ${myActs().at(-1)?.seq}`);
      check("MM22 (setup) a label on the chair, my last act", la2);
      await gizmoCancel("MM22 Ctrl+Z mid gizmo drag cancels it (the box and the table it carried back where the log has them, every sample ended, nothing written for it)",
        () => key("KeyZ", { ctrlKey: true }));
      check("MM22 …and the undo it carried on with took the chair's label away", await waitDisk(() => !disk().entities[NODE.get("mm-chair")]?.c.label, 4000), disk().entities[NODE.get("mm-chair")]?.c.label);
      await gizmoCancel("MM23 the table (a follower) dropped from the selection mid gizmo drag cancels it, as a mesh drag's does (MM19): everything back, nothing written",
        () => page(`(await import('/lib/edit/selection.js')).set(['mm-box']); return true;`));
    }
    // redo mid-drag ends the drag as undo does, then redoes (Winifred, #352): a label on the chair, undone, is my redo for it
    const redoable = async (label: string, tag: string) => {
      const ok = await page(`const W = await import('/lib/edit/writes.js'); const OP = await import('/shared/requests.js');
        if (!(await W.sendOps([OP.set('mm-chair', 'label', '${tag}')], { what: 'label the chair' })).ok) return false; return (await W.undo()).ok && W.stacks().redo.length > 0;`);
      const gone = await waitDisk(() => disk().entities[NODE.get("mm-chair")]?.c.label !== tag, 4000);   // back to the label before it
      check(`${label} (setup) a label on the chair, undone: my redo`, ok && gone);
    };
    const redone = (tag: string) => waitDisk(() => disk().entities[NODE.get("mm-chair")]?.c.label === tag, 4000);
    await redoable("MM45", "redo me");
    await midCancel("MM45 Ctrl+Shift+Z mid-drag cancels the drag (the box and the table back where the log has them, every sample ended, nothing written for it), then redoes",
      () => key("KeyZ", { ctrlKey: true, shiftKey: true }));
    check("MM45 …the redo it carried on with put the chair's label back", await redone("redo me"), disk().entities[NODE.get("mm-chair")]?.c.label);
    await redoable("MM45 gizmo", "redo me too");
    await gizmoCancel("MM45 Ctrl+Shift+Z mid gizmo drag cancels it (the box and the table back where the log has them, every sample ended, nothing written for it)",
      () => key("KeyZ", { ctrlKey: true, shiftKey: true }));
    check("MM45 …and the gizmo's redo put the chair's label back", await redone("redo me too"), disk().entities[NODE.get("mm-chair")]?.c.label);
    await page(`const W = await import('/lib/edit/writes.js'); const OP = await import('/shared/requests.js'); return (await W.sendOps([OP.unset('mm-chair', 'label')], { what: 'unlabel the chair' })).ok;`);
    // a transform reset (Alt+R: scale) mid-drag ends the drag first, as undo and redo do: it writes the dragged things, and a drag
    // carried on through it moved its followers from a lead the reset's answer put back (cold read of #352). Nothing the drag
    // did is written: only the reset's own requests, one thing each, never the drag's one batch of the box and the table
    { const tf51 = () => JSON.stringify(["mm-box", "mm-tbl"].map((n) => disk().entities[NODE.get(n)]?.c.transform ?? null));
      const n51 = myActs().length, before51 = tf51();
      await midCancel("MM51 Alt+R (a scale reset) mid-drag cancels the drag (the box and the table back where the log has them, every sample ended, no move written), then resets",
        () => key("KeyR", { altKey: true }), () => true, (x) => x.e.verb !== "batch" || (x.e.body?.args?.requests?.length ?? 0) <= 1);
      // the reset's own acts undone (one per thing), so the rows after it start from the scene they always had
      const resets = myActs().slice(n51).filter((x) => x.e.verb !== "undo").length;
      check("MM51 …and the reset went ahead after the drag ended, with one act for each thing it reset", resets > 0, { resets, acts: actsSince(n51) });
      await page(`const W = await import('/lib/edit/writes.js'); for (let k = 0; k < ${resets}; k++) await W.undo(); return true;`);
      await waitDisk(() => tf51() === before51, 6000);
      await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3); await settle(); }
    // a transform reset while a gizmo handle is held (Winifred, review of 400af0c51, 1): the reset ends the drag; with the button still
    // down, the reset lands on the record and the handle moves on. The box stays where the log has it while held and after the
    // release, and the release's last sample to everyone else says that pose, not where the handle dragged it
    { const tf54 = () => JSON.stringify(["mm-box", "mm-tbl"].map((n) => disk().entities[NODE.get(n)]?.c.transform ?? null));
      const n54 = myActs().length, before54 = tf54(), B0 = pose("mm-box"), d0 = bobDrags.length;
      await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
      const on = await waitFor(`globalThis.__gizmo?.().attached === 'mm-box'`); await frames(2);
      await gizmoDrag("mm-box", 0.5); await frames(2);
      await watchBar(); await key("KeyG", { altKey: true });
      const landed = await waitDisk(() => !near(pose("mm-box"), B0), 6000); await onRecord("mm-box"); await frames(3);
      const said54 = await barSaw();   // the reset's own line ('translate reset … — Ctrl+Z undoes'), never the cancelled drag's
      await evalJson(`import('/lib/world.js').then((m) => { m.entities.get('mm-box').position.x += 0.4; globalThis.__gizmo().controls.dispatchEvent({ type: 'objectChange' }); return true; })`); await frames(3);
      const held = (await localOf(["mm-box"]))?.[0], rec = pose("mm-box");
      await gizmoUp(); await frames(3); await caughtUp();
      const after = (await localOf(["mm-box"]))?.[0], last = bobDrags.slice(d0).filter((m) => m.id === NODE.get("mm-box")).at(-1);
      check("MM54 Alt+G with a gizmo handle held ends the drag: once the reset is on the record, the handle moving on leaves the box where the log has it, and the release's last sample says that pose",
        on && landed && near(held, rec) && near(after, rec) && last?.end === true && near(last?.pos, rec), { on, landed, held, after, rec, last: last && { pos: last.pos, end: last.end } });
      check("MM54 …and the status line says the reset happened, not that something was cancelled", said54?.some((t) => /reset/.test(t)) && !said54.some((t) => /cancelled/.test(t)), { said54 });
      const resets = myActs().slice(n54).filter((x) => x.e.verb !== "undo").length;
      await page(`const W = await import('/lib/edit/writes.js'); for (let k = 0; k < ${resets}; k++) await W.undo(); return true;`);
      await waitDisk(() => tf54() === before54, 6000);
      await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3); await settle(); }
    // a transform reset or a redo with no drag in hand leaves the selection's status strip (its name and lock box) as it was, as on main:
    // they end a drag in hand, they don't deselect (Winifred, review of c9de09de8; the automatic review's should-fix). Each one's own
    // line (2.2 s) shows over the strip; the row waits for the strip to come back under it
    { const stripBack = () => waitFor(`import('/lib/ui/ui.js').then((u) => u.statusShown() === 'selection' && !!document.querySelector('#hintbar [data-bact="lock"]'))`, 6000);
      const B0 = pose("mm-box");
      await page(`const b = await import('/lib/edit/build.js'); b.setTool('move'); b.select('mm-box'); return true;`);
      const shown = await stripBack();
      await key("KeyG", { altKey: true });
      const reset = await waitDisk(() => !near(pose("mm-box"), B0), 6000); await onRecord("mm-box");
      const afterReset = await stripBack();
      // the reset undone (writes.js's undo, which leaves the selection) and the box's select() run again: the same for a redo of it
      await page(`await (await import('/lib/edit/writes.js')).undo(); return true;`); await waitDisk(() => near(pose("mm-box"), B0), 6000); await onRecord("mm-box");
      await page(`(await import('/lib/edit/build.js')).select('mm-box'); return true;`);
      const canRedo = await waitFor(`globalThis.__editWrites().redo.length > 0`), shown2 = await stripBack();
      await key("KeyZ", { ctrlKey: true, shiftKey: true });
      const redone = await waitDisk(() => !near(pose("mm-box"), B0), 6000); await onRecord("mm-box");
      const afterRedo = await stripBack();
      check("MM68 Alt+G and a redo with no drag in hand leave the selection's status strip (its name and lock box) on the bar under their own line",
        shown && reset && afterReset && canRedo && shown2 && redone && afterRedo, { shown, reset, afterReset, canRedo, shown2, redone, afterRedo, bar: await statusLine() });
      // the redone reset undone, so the rows after start from the scene they had
      await page(`await (await import('/lib/edit/writes.js')).undo(); return true;`); await waitDisk(() => near(pose("mm-box"), B0), 6000);
      await onRecord("mm-box"); await frames(3); await settle(); }
    // the followers' selection boxes move with their things during a group drag (Winifred, review of 400af0c51, 3): panels.js draws a
    // box for each selected thing after the first, and the drag moves the followers without a selection or an entity event
    { const at55 = await evalJson(`__mmPress('mm-box', 'mm-tbl')`);
      await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
      const B0 = pose("mm-box"), T0 = pose("mm-tbl"), n55 = myActs().length; let mid: any = null;
      if (at55) await gesture(at55, [at55[0] + 40, at55[1] + 10], async () => { mid = await evalJson(`Promise.all([import('/lib/core.js'), import('/lib/world.js')]).then(([c, w]) => { const T = c.THREE;
        const boxes = []; c.scene.traverse((o) => { if (o.type === 'BoxHelper' && o.material?.opacity === 0.55) { o.geometry.computeBoundingBox(); boxes.push(o.geometry.boundingBox.getCenter(new T.Vector3()).toArray()); } });
        return { boxes, tbl: new T.Box3().setFromObject(w.entities.get('mm-tbl')).getCenter(new T.Vector3()).toArray(), tblAt: w.entities.get('mm-tbl').position.toArray() }; })`); });
      await frames(3); await caughtUp();
      const moved = !!mid && !near(mid.tblAt, T0);
      check("MM55 mid group drag, the follower's selection box is drawn around the follower where the drag has it, not where it was",
        !!at55 && moved && mid.boxes.length === 1 && near(mid.boxes[0], mid.tbl, 0.01), { at55, mid, T0 });
      if (myActs().length > n55) { await undo(); await waitDisk(() => near(pose("mm-box"), B0) && near(pose("mm-tbl"), T0)); }
      await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3); await settle(); }
    // every selected thing's box moves with it during a group drag, a thing riding another too (the cold read of 2b97004ef): one riding is left out
    // of the followers (it rides), so a redraw of the followers' boxes alone left its box behind. `boxAt(n)`: is some selection box
    // drawn around `n` where it is now (the table's move is the gap a stale box shows)
    const boxesMid = (n: string) => evalJson(`Promise.all([import('/lib/core.js'), import('/lib/world.js')]).then(([c, w]) => { const T = c.THREE;
      const boxes = []; c.scene.traverse((o) => { if (o.type === 'BoxHelper' && o.material?.opacity === 0.55) { o.geometry.computeBoundingBox(); boxes.push(o.geometry.boundingBox.getCenter(new T.Vector3()).toArray()); } });
      return { boxes, at: new T.Box3().setFromObject(w.entities.get('${n}')).getCenter(new T.Vector3()).toArray() }; })`);
    // a press point whose first hit is `lead`'s own object (the nearest thing with an id, as build.js pickHit resolves a press), not a
    // thing riding it, over `under` when one is named: scanned over the lead's projected box
    const ownPress = (lead: string, under: string | null) => evalJson(`Promise.all([import('/lib/core.js'), import('/lib/world.js')]).then(([c, w]) => { const T = c.THREE, L = w.entities.get('${lead}'), b = new T.Box3().setFromObject(L);
        const own = (x, y) => { const rc = new T.Raycaster(); rc.setFromCamera(new T.Vector2(x / innerWidth * 2 - 1, -(y / innerHeight) * 2 + 1), c.camera); const h = rc.intersectObjects([...w.entities.values()].filter(Boolean), true)[0];
          let r = h?.object; while (r && !r.userData.entityId) r = r.parent; return r === L; };
        const xs = [], ys = []; for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) { const s = new T.Vector3(x, y, z).project(c.camera); xs.push((s.x + 1) / 2 * innerWidth); ys.push((1 - s.y) / 2 * innerHeight); }
        for (let y = Math.max(4, Math.round(Math.min(...ys))); y <= Math.min(innerHeight - 4, Math.max(...ys)); y += 4) for (let x = Math.max(4, Math.round(Math.min(...xs))); x <= Math.min(innerWidth - 4, Math.max(...xs)); x += 4) if (own(x, y) && __mmHit(x, y, '${lead}', ${under ? `'${under}'` : "null"}).onTop) return [x, y];
        return null; })`);
    const ridingRow = async (label: string, sel: string[], lead: string, under: string | null, riding: string, moved: string) => {
      const at = await ownPress(lead, under);   // on the lead itself (a press on the kid makes the kid the lead)
      await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(${JSON.stringify(sel)}); return true;`); await frames(2);
      const P0 = Object.fromEntries(sel.map((n) => [n, pose(n)])), M0 = (await localOf([moved]))?.[0], n0 = myActs().length; let mid: any = null, movedMid: any = null;
      if (at) await gesture(at, [at[0] + 40, at[1] + 10], async () => { mid = await boxesMid(riding); movedMid = (await localOf([moved]))?.[0]; });
      await frames(3); await caughtUp();
      const why = at ? null : await evalJson(`Promise.all([import('/lib/core.js'), import('/lib/world.js')]).then(([c, w]) => { const T = c.THREE, L = w.entities.get('${lead}'); const s = new T.Box3().setFromObject(L).getCenter(new T.Vector3()).project(c.camera);
        const x = (s.x + 1) / 2 * innerWidth, y = (1 - s.y) / 2 * innerHeight; const h = __mmHit(Math.round(x), Math.round(y), '${lead}', ${under ? `'${under}'` : "null"}); return { px: [Math.round(x), Math.round(y)], z: +s.z.toFixed(3), h, kidParent: w.entities.get('mm-kid')?.parent?.userData?.entityId ?? w.entities.get('mm-kid')?.parent?.type }; })`);
      check(label, !!at && !!mid && !near(movedMid, M0) && mid.boxes.some((b: number[]) => near(b, mid.at, 0.01)), { at, why, mid, movedMid, M0 });
      if (myActs().length > n0) { await undo(); await waitDisk(() => sel.every((n) => near(pose(n), P0[n]))); }
      for (const n of sel) await onRecord(n); await frames(3); await settle();
    };
    // a selected thing riding a follower: the chair attached under the table (the cold read's row)
    await page(`const w = await import('/lib/world.js'); w.entities.get('mm-tbl').attach(w.entities.get('mm-chair')); return true;`);
    await ridingRow("MM59 mid group drag, a selected thing riding a follower (the chair, under the table) has its box drawn where it now is", ["mm-box", "mm-tbl", "mm-chair"], "mm-box", "mm-tbl", "mm-chair", "mm-tbl");
    await page(`const { scene } = await import('/lib/core.js'); const w = await import('/lib/world.js'); scene.attach(w.entities.get('mm-chair')); return true;`); await onRecord("mm-chair");
    // a thing riding another, parented in the log: the kid back on its cart, as the fold has it (MM0 drew it off; it goes off again after, for MM44)
    await page(`const w = await import('/lib/world.js'); w.entities.get('mm-cart').attach(w.entities.get('mm-kid')); return true;`);
    await ridingRow("MM60 mid group drag, the kid riding its cart (a follower, parented in the log) has its box drawn where it now is", ["mm-box", "mm-cart", "mm-kid"], "mm-box", "mm-tbl", "mm-kid", "mm-cart");
    // a selected thing riding the lead, and nothing else following: the cart dragged with its kid
    await frame("mm-cart", 4);   // margin: the cart and its kid well inside the view, so a press point is not at the scan's edge
    await ridingRow("MM61 mid drag of the cart, its selected kid (riding the lead, no other follower) has its box drawn where it now is", ["mm-cart", "mm-kid"], "mm-cart", null, "mm-kid", "mm-cart");
    // MM54 on a thing that rides another, the kid on its cart as the lead (Winifred, review of 1ca0564a5, `12`): a parented thing's new
    // pose comes as its mount (realize/models.js execMount says 'mount'), after the 'place' of the pose word, so the cancelled drag's hold
    // must take the pose from the mount too, or the handle moving on puts the old offset back. Alt+G sets the offset to 0, far from where
    // the kid was placed. The box follows, as the table does in MM54: a lone drag's release sends no sample (its put-back's, before the
    // reset, is its last), and a group's release sends the lead's pose, the pin, to everyone else
    { await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-kid', 'mm-box']); return true;`);
      const on = await waitFor(`globalThis.__gizmo?.().attached === 'mm-kid'`); await frames(2);
      const rides = await evalJson(`import('/lib/world.js').then((m) => m.entities.get('mm-kid').parent === m.entities.get('mm-cart'))`);
      const K0 = pose("mm-kid"), B0 = pose("mm-box"), n66 = myActs().length, d0 = bobDrags.length;
      await gizmoDrag("mm-kid", 0.5); await frames(2);
      await key("KeyG", { altKey: true });
      const landed = await waitDisk(() => !near(pose("mm-kid"), K0), 6000); await onRecord("mm-kid"); await frames(3);
      await evalJson(`import('/lib/world.js').then((m) => { m.entities.get('mm-kid').position.x += 0.4; globalThis.__gizmo().controls.dispatchEvent({ type: 'objectChange' }); return true; })`); await frames(3);
      const held = (await localOf(["mm-kid"]))?.[0], rec = pose("mm-kid");
      await gizmoUp(); await frames(3); await caughtUp();
      const after = (await localOf(["mm-kid"]))?.[0], last = bobDrags.slice(d0).filter((m) => m.id === NODE.get("mm-kid")).at(-1);
      check("MM66 Alt+G with a gizmo handle held on the kid riding its cart (the box following): once the reset is on the record, the handle moving on leaves the kid where the log has it, and the release's last sample says that pose",
        on && rides && landed && near(held, rec) && near(after, rec) && last?.end === true && near(last?.pos, rec), { on, rides, landed, K0, held, after, rec, last: last && { pos: last.pos, end: last.end } });
      const resets = myActs().slice(n66).filter((x) => x.e.verb !== "undo").length;
      await page(`const W = await import('/lib/edit/writes.js'); for (let k = 0; k < ${resets}; k++) await W.undo(); return true;`);
      await waitDisk(() => near(pose("mm-kid"), K0) && near(pose("mm-box"), B0), 6000);
      await onRecord("mm-kid"); await onRecord("mm-box"); await frames(3); await settle(); }
    // someone else's drag of a carrier moves the box of a selected thing riding it, the ending sample too (Winifred, review of 1ca0564a5,
    // `15`): the kid's box is measured from its world matrix, which build.js's peer 'drag' handler must bring up to date before it says
    // 'selection-moved', or the box is drawn where the cart was one sample before
    { await page(`(await import('/lib/edit/selection.js')).set(['mm-box', 'mm-kid']); return true;`); await frames(2);
      const C0 = (await localOf(["mm-cart"]))?.[0];
      bob.send(JSON.stringify({ type: "drag", id: NODE.get("mm-cart"), pos: [C0[0] + 0.6, C0[1], C0[2]], yaw: 0 }));
      const came = await waitFor(`import('/lib/world.js').then((m) => Math.abs(m.entities.get('mm-cart').position.x - ${C0[0] + 0.6}) < 0.01)`, 4000); await frames(2);
      const mid = await boxesMid("mm-kid");
      bob.send(JSON.stringify({ type: "drag", id: NODE.get("mm-cart"), pos: C0, yaw: 0, end: true }));
      const back = await waitFor(`import('/lib/world.js').then((m) => Math.abs(m.entities.get('mm-cart').position.x - ${C0[0]}) < 0.01)`, 4000); await frames(2);
      const last = await boxesMid("mm-kid");
      check("MM67 another person's live drag of a carrier moves the box of the selected thing riding it (the kid on its cart), to the last sample that ends it",
        came && back && mid.boxes.some((b: number[]) => near(b, mid.at, 0.01)) && last.boxes.some((b: number[]) => near(b, last.at, 0.01)), { came, back, mid, last, C0 });
      // the cart where the log has it whatever bob's samples did, for the rows after this one
      await page(`(await import('/lib/base.js')).bus.emit('pose-revert', { id: 'mm-cart' }); return true;`);
      await onRecord("mm-cart"); await frames(3); await settle(); }
    await page(`const { scene } = await import('/lib/core.js'); const w = await import('/lib/world.js'); scene.attach(w.entities.get('mm-kid')); return true;`);
    // a thing grabbed with one of its ancestors also selected: the topmost selected ancestor moves and the grabbed thing rides it,
    // whichever of the two was selected first, through the mesh drag and the gizmo (Unity, Blender; Rab, #352: "if I select the chair
    // THEN shift-select the table, it only moves the chair"). A desk off to the side with a lamp parented on it, the lamp grabbed
    { NAMES.push("mm-desk", "mm-lamp");
      const made = await place("mm-desk", [sx - 6, 0, sz - 7], [0.8, 0.5, 0.8]) && await place("mm-lamp", [0, 2.5, 0], [0.4, 0.6, 0.4], { parent: { to: "mm-desk", order: "a0" } });
      const rides = made && await waitFor(`import('/lib/world.js').then((m) => m.entities.get('mm-lamp')?.parent === m.entities.get('mm-desk'))`);
      check("MM (setup) a desk with a lamp riding it (parented in the log, drawn under it)", rides, { made, rides });
      // world position and turn, from three (the log's lamp pose is in the desk's frame)
      const worldOf = (n: string) => evalJson(`Promise.all([import('/lib/core.js'), import('/lib/world.js')]).then(([c, w]) => { const o = w.entities.get('${n}'); o.updateWorldMatrix(true, false);
        return { p: o.getWorldPosition(new c.THREE.Vector3()).toArray(), q: o.getWorldQuaternion(new c.THREE.Quaternion()).toArray() }; })`);
      const qOf = (n: string) => disk().entities[NODE.get(n)]?.c.transform?.q ?? [0, 0, 0, 1];
      const turnOf = (a: number[], b: number[]) => 2 * Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3])));
      const sub = (a: number[], b: number[]) => a.map((v, i) => v - b[i]);
      const wroteIds = (n0: number) => myActs().slice(n0).flatMap(({ e }) => e.verb === "batch" ? e.body.args.requests.map((r: any) => r.args?.id) : [e.body?.args?.id]);
      const putBack = async (n0: number, D0: any, L0: any) => { if (myActs().length > n0) { await undo(); await waitDisk(() => near(pose("mm-desk"), D0) && near(pose("mm-lamp"), L0)); }
        await onRecord("mm-desk"); await onRecord("mm-lamp"); await frames(3); await settle(); };
      const meshRow = async (label: string, sel: string[]) => {
        await frame("mm-desk", 3);
        const at = rides ? await ownPress("mm-lamp", null) : null;
        await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(${JSON.stringify(sel)}); return true;`); await frames(2);
        const D0 = pose("mm-desk"), L0 = pose("mm-lamp"), DW0 = await worldOf("mm-desk"), LW0 = await worldOf("mm-lamp"), n0 = myActs().length;
        const drag = at ? await gesture(at, [at[0] + 40, at[1] + 10]) : null;
        await waitDisk(() => myActs().length > n0, 4000); await frames(3); await caughtUp(); await onRecord("mm-desk"); await onRecord("mm-lamp"); await frames(3);
        const D1 = pose("mm-desk"), L1 = pose("mm-lamp"), DW1 = await worldOf("mm-desk"), LW1 = await worldOf("mm-lamp"), ids = wroteIds(n0);
        check(label, !!at && myActs().length === n0 + 1 && Math.hypot(D1[0] - D0[0], D1[2] - D0[2]) > 0.05 && near(L1, L0) && ids.includes(NODE.get("mm-desk")) && !ids.includes(NODE.get("mm-lamp"))
          && near(sub(LW1.p, LW0.p), sub(DW1.p, DW0.p)), { at, drag, D0, D1, L0, L1, desk: sub(DW1.p, DW0.p), lamp: sub(LW1.p, LW0.p), acts: actsSince(n0) });
        await putBack(n0, D0, L0);
      };
      await meshRow("MM69 the lamp selected, then its desk: a mesh drag of the lamp moves the desk, and the lamp rides it (one write, the desk's; the lamp's own pose on the desk unchanged)", ["mm-lamp", "mm-desk"]);
      await meshRow("MM70 the desk selected, then its lamp: the same (the desk moves, the lamp rides it)", ["mm-desk", "mm-lamp"]);
      { // the gizmo's turn: the handles' thing turned 30° about up, as a rotate handle does
        await page(`(await import('/lib/edit/build.js')).setTool('rotate'); (await import('/lib/edit/selection.js')).set(['mm-lamp', 'mm-desk']); return true;`);
        const on = await waitFor(`globalThis.__gizmo?.().attached != null`); await frames(2);
        const D0 = pose("mm-desk"), L0 = pose("mm-lamp"), Dq0 = qOf("mm-desk"), Lq0 = qOf("mm-lamp"), LW0 = await worldOf("mm-lamp"), n0 = myActs().length;
        const attached = await evalJson(`globalThis.__gizmo().attached`);
        await evalJson(`(() => { const c = globalThis.__gizmo().controls; c.dispatchEvent({ type: 'dragging-changed', value: true });
          return Promise.all([import('/lib/core.js'), import('/lib/world.js')]).then(([k, m]) => { const o = m.entities.get(globalThis.__gizmo().attached), T = k.THREE;
            o.quaternion.premultiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), Math.PI / 6)); o.updateMatrixWorld(true); c.dispatchEvent({ type: 'objectChange' }); return true; }); })()`);
        // held 8 frames, past two of the gizmo's 4-frame syncs: with the handles on the desk and the lamp first in the selection,
        // the in-drag check must not take that for a changed selection and cancel the drag (the cold read of f2998e2f3, `2`)
        await frames(8); await gizmoUp(); await waitDisk(() => myActs().length > n0, 4000); await frames(3); await caughtUp(); await onRecord("mm-desk"); await onRecord("mm-lamp"); await frames(3);
        const LW1 = await worldOf("mm-lamp"), ids = wroteIds(n0);
        check("MM71 the lamp selected, then its desk: a gizmo turn turns the desk, and the lamp rides it (the desk's turn written, the lamp's own turn on the desk unchanged, its world turn the desk's)",
          on && Math.abs(turnOf(qOf("mm-desk"), Dq0) - Math.PI / 6) < 1e-3 && turnOf(qOf("mm-lamp"), Lq0) < 1e-6 && Math.abs(turnOf(LW1.q, LW0.q) - Math.PI / 6) < 1e-3
            && ids.includes(NODE.get("mm-desk")) && !ids.includes(NODE.get("mm-lamp")),
          { on, attached, Dq0, Dq1: qOf("mm-desk"), Lq0, Lq1: qOf("mm-lamp"), lampWorldTurn: turnOf(LW1.q, LW0.q), acts: actsSince(n0) });
        await page(`(await import('/lib/edit/build.js')).setTool('move'); return true;`);
        await putBack(n0, D0, L0);
      }
      const groupTurn = async (label: string, own: boolean) => {
        await page(`(await import('/lib/edit/build.js')).setTool('rotate'); (await import('/lib/edit/selection.js')).set(['mm-chair', 'mm-plat']); return true;`);
        const on = await waitFor(`globalThis.__gizmo?.().attached === 'mm-chair'`); await frames(6);
        const H0 = pose("mm-chair"), P0 = pose("mm-plat"), Hq0 = qOf("mm-chair"), Pq0 = qOf("mm-plat"), n0 = myActs().length, d0 = bobDrags.length;
        const seat = await evalJson(`globalThis.__gizmo().proxyPos`);
        await evalJson(`(() => { const c = globalThis.__gizmo().controls; c.dispatchEvent({ type: 'dragging-changed', value: true });
          return import('/lib/core.js').then((k) => { const o = c.object, T = k.THREE;
            o.quaternion.premultiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), Math.PI / 2)); o.updateMatrixWorld(true); c.dispatchEvent({ type: 'objectChange' }); return true; }); })()`);
        await frames(3); await gizmoUp(); await waitDisk(() => myActs().length > n0, 4000); await frames(3); await caughtUp(); await onRecord("mm-chair"); await onRecord("mm-plat");
        const H1 = pose("mm-chair"), P1 = pose("mm-plat"), C = H0.map((v: number, i: number) => (v + P0[i]) / 2);
        const orbit = (p: number[]) => [C[0] + (p[2] - C[2]), p[1], C[2] - (p[0] - C[0])];
        const wantH = own ? H0 : orbit(H0), wantP = own ? P0 : orbit(P0);
        const seen = (n: string) => bobDrags.slice(d0).filter((m) => m.id === NODE.get(n)).at(-1);
        check(label, on && myActs().length === n0 + 1 && near(H1, wantH) && near(P1, wantP) && (own || near(seat, C))
            && Math.abs(turnOf(qOf("mm-chair"), Hq0) - Math.PI / 2) < 1e-3 && Math.abs(turnOf(qOf("mm-plat"), Pq0) - Math.PI / 2) < 1e-3
            && near(seen("mm-chair")?.pos, wantH) && near(seen("mm-plat")?.pos, wantP),
          { on, seat, C, H0, H1, wantH, P0, P1, wantP, bob: [seen("mm-chair"), seen("mm-plat")], acts: actsSince(n0) });
        if (myActs().length > n0) { await undo(); await waitDisk(() => near(pose("mm-chair"), H0) && near(pose("mm-plat"), P0)); }
        await page(`(await import('/lib/edit/build.js')).setTool('move'); return true;`);
        await onRecord("mm-chair"); await onRecord("mm-plat"); await frames(3);
      };
      await groupTurn("MM86 the chair and the platform, a gizmo turn in world axes: they turn as one about their shared centre (the handles there), one act, and Bob's last samples say the same", false);
      const menuPick = await page(`(await import('/lib/edit/build.js')).setTool('rotate'); document.querySelector('.edit-tool[data-tool="rotate"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        const row = [...document.querySelectorAll('.edit-space-pop .edit-menu-item')].find((b) => /individual origins/.test(b.textContent)); row?.click();
        return { row: !!row, on: (await import('/lib/edit/build.js')).getOwnOrigins?.() ?? null };`);
      check("MM87 the rotate tool's right-click menu offers individual origins, and picking it turns it on", menuPick?.row === true && menuPick?.on === true, menuPick);
      await groupTurn("MM88 …and with it on, the same turn turns each in place about its own origin", true);
      await page(`(await import('/lib/edit/build.js')).setOwnOrigins?.(false); return true;`);
      const scansFollower = (rotSpace: string, own: boolean) => page(`const b = await import('/lib/edit/build.js'); b.setTool('rotate'); b.setSpace('rotate', '${rotSpace}'); b.setOwnOrigins(${own});
        (await import('/lib/edit/selection.js')).set(['mm-chair', 'mm-plat']);
        const w = await import('/lib/world.js'), bus = (await import('/lib/base.js')).bus, get = w.entities.get, seen = [];
        w.entities.get = function (id) { seen.push(id); return get.call(this, id); };
        try { bus.emit('grip-edit'); } finally { w.entities.get = get; }
        return { plat: seen.includes('mm-plat'), attached: globalThis.__gizmo?.().attached ?? null };`);
      const scanWorld = await scansFollower("world", false), scanObject = await scansFollower("object", false), scanOwn = await scansFollower("world", true);
      check("MM89 the gizmo looks for a shared centre only for a world-axes turn without individual origins: it looks the platform up then, not under object axes or individual origins",
        scanWorld?.plat === true && scanObject?.plat === false && scanOwn?.plat === false && scanObject?.attached === NODE.get("mm-chair") && scanOwn?.attached === NODE.get("mm-chair"),
        { scanWorld, scanObject, scanOwn });
      await page(`const b = await import('/lib/edit/build.js'); b.setSpace('rotate', 'world'); b.setOwnOrigins(false); b.setTool('move'); return true;`);
      // a click that never travels acts on the pressed thing, not on the ancestor that would have led its drag (the cold read, `3`)
      const clickRow = async (label: string, sel: string[], shift: boolean, want: string[]) => {
        await frame("mm-desk", 3);
        const at = rides ? await ownPress("mm-lamp", null) : null;
        await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(${JSON.stringify(sel)}); return true;`); await frames(2);
        const n0 = myActs().length;
        if (at) await evalJson(`import('/lib/core.js').then((m) => (m.canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, shiftKey: ${shift}, clientX: ${at[0]}, clientY: ${at[1]} })),
          dispatchEvent(new MouseEvent('mouseup', { bubbles: true, shiftKey: ${shift}, clientX: ${at[0]}, clientY: ${at[1]} })), true))`);
        await frames(3);
        const ids = await evalJson(`import('/lib/edit/selection.js').then((m) => m.selection().ids)`);
        check(label, !!at && JSON.stringify(ids) === JSON.stringify(want.map((n) => NODE.get(n))) && myActs().length === n0, { at, ids, want: want.map((n) => NODE.get(n)), acts: actsSince(n0) });
      };
      await clickRow("MM72 the lamp selected, then its desk: a click on the lamp that doesn't travel selects just the lamp (not the desk its drag would move)", ["mm-lamp", "mm-desk"], false, ["mm-lamp"]);
      await clickRow("MM73 the desk selected, then its lamp: a Shift-click on the lamp that doesn't travel takes the lamp out of the selection", ["mm-desk", "mm-lamp"], true, ["mm-desk"]);
      { // a press that never travels, and a selection made elsewhere before its release (the Hierarchy, a reply): the release's click
        // leaves that newer selection alone (bot review of f60a13524, `18`)
        await frame("mm-desk", 3);
        const at = rides ? await ownPress("mm-lamp", null) : null;
        await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-lamp', 'mm-desk']); return true;`); await frames(2);
        if (at) await evalJson(`import('/lib/core.js').then((m) => (m.canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: ${at[0]}, clientY: ${at[1]} })), true))`);
        const pressed = await evalJson(`globalThis.__buildDrag?.()?.armed === false`);
        await page(`(await import('/lib/edit/selection.js')).set(['mm-chair']); return true;`); await frames(2);
        await evalJson(`(dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: ${at?.[0] ?? 0}, clientY: ${at?.[1] ?? 0} })), true)`); await frames(3);
        const ids = await evalJson(`import('/lib/edit/selection.js').then((m) => m.selection().ids)`);
        check("MM81 a press on the lamp that never travels, the chair selected elsewhere before its release: the chair stays selected",
          !!at && pressed && JSON.stringify(ids) === JSON.stringify([NODE.get("mm-chair")]), { at, pressed, ids }); }
      // the primary (the Inspector's thing) through a press led by an ancestor: every primary the selection had, in order. panels.js
      // ends a pose scrub and drops a pending lock question on any change of it, so a switch to the desk and back is the bug, not
      // only where it ends (the coordinator, on the cold read of f2998e2f3, `1`)
      await page(`const { bus } = await import('/lib/base.js'); const { sceneSelected } = await import('/lib/scenegraph.js');
        if (!globalThis.__primWatch) { globalThis.__primWatch = true; bus.on('selection', () => { if (globalThis.__prims) __prims.push(sceneSelected()); }); } return true;`);
      const primsFrom = () => page(`globalThis.__prims = []; return true;`), primsSeen = (): Promise<string[]> => page(`const p = globalThis.__prims; globalThis.__prims = null; return p;`);
      const primary = () => evalJson(`import('/lib/scenegraph.js').then((m) => m.sceneSelected())`);
      { await frame("mm-desk", 3);
        const at = rides ? await ownPress("mm-lamp", null) : null;
        await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-lamp', 'mm-desk']); return true;`); await frames(2);
        await primsFrom();
        if (at) await evalJson(`import('/lib/core.js').then((m) => (m.canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: ${at[0]}, clientY: ${at[1]} })),
          dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: ${at[0]}, clientY: ${at[1]} })), true))`);
        await frames(3);
        const seen = await primsSeen(), lamp = NODE.get("mm-lamp");
        check("MM74 the lamp first, its desk selected too: a click on the lamp never makes the desk the primary, not even for a moment (no pose scrub or lock question ended by it)",
          !!at && seen.length > 0 && seen.every((x) => x === lamp), { at, seen, lamp }); }
      { await frame("mm-desk", 3);
        const at = rides ? await ownPress("mm-lamp", null) : null;
        await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-lamp', 'mm-desk']); return true;`); await frames(2);
        const D0 = pose("mm-desk"), L0 = pose("mm-lamp"), n0 = myActs().length;
        await primsFrom();
        let mid: any = null;
        if (at) await gesture(at, [at[0] + 40, at[1] + 10], async () => { mid = await primary(); });
        await waitDisk(() => myActs().length > n0, 4000); await frames(3); await caughtUp();
        const seen = await primsSeen(), after = await primary(), lamp = NODE.get("mm-lamp");
        check("MM75 a mesh drag of the lamp led by its desk keeps the lamp the primary (the Inspector's) during the drag and after it, while the desk moves",
          !!at && mid === lamp && after === lamp && (seen ?? []).every((x) => x === lamp) && !near(pose("mm-desk"), D0) && near(pose("mm-lamp"), L0), { at, mid, after, seen, lamp, D0, D1: pose("mm-desk"), acts: actsSince(n0) });
        await putBack(n0, D0, L0); }
      { // the gizmo's move with the ancestor selected (MM71 is its turn): the handles' thing moved 0.5 m along x, held past two syncs
        await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-lamp', 'mm-desk']); return true;`);
        const on = await waitFor(`globalThis.__gizmo?.().attached != null`); await frames(2);
        const D0 = pose("mm-desk"), L0 = pose("mm-lamp"), LW0 = await worldOf("mm-lamp"), n0 = myActs().length;
        await evalJson(`(() => { const c = globalThis.__gizmo().controls; c.dispatchEvent({ type: 'dragging-changed', value: true });
          return import('/lib/world.js').then((m) => { const o = m.entities.get(globalThis.__gizmo().attached); o.position.x += 0.5; o.updateMatrixWorld(true); c.dispatchEvent({ type: 'objectChange' }); return true; }); })()`);
        await frames(8); await gizmoUp(); await waitDisk(() => myActs().length > n0, 4000); await frames(3); await caughtUp(); await onRecord("mm-desk"); await onRecord("mm-lamp"); await frames(3);
        const LW1 = await worldOf("mm-lamp"), D1 = pose("mm-desk"), ids = wroteIds(n0), prim = await primary();
        check("MM76 the lamp selected, then its desk: a gizmo move moves the desk 0.5 m, and the lamp rides it (its own pose on the desk unchanged, its world moved the same); the lamp stays the primary",
          on && !!D1 && Math.abs(D1[0] - D0[0] - 0.5) < 1e-3 && Math.abs(D1[2] - D0[2]) < 1e-3 && near(pose("mm-lamp"), L0) && near(sub(LW1.p, LW0.p), [0.5, 0, 0], 1e-3)
            && ids.includes(NODE.get("mm-desk")) && !ids.includes(NODE.get("mm-lamp")) && prim === NODE.get("mm-lamp"), { on, D0, D1, L0, L1: pose("mm-lamp"), lampWorld: sub(LW1.p, LW0.p), prim, acts: actsSince(n0) });
        await putBack(n0, D0, L0); }
      { // the residency sweep must not demote what the handles or a drag move. models.js asks at the moment it weighs a demotion
        // (world.js isEditHeld): the primary, the gizmo's lead (the desk, under the lamp first), and the thing a gizmo or mesh drag in
        // flight moves, whatever tool is picked meanwhile (the cold reads of 9785e70c8 and aed2465c3). A demotion can't be forced
        // honestly here (the desk carries the lamp, so canDemote refuses it anyway): the row asks the probe models.js asks
        const held = (ns: string[]) => evalJson(`import('/lib/world.js').then((m) => ${JSON.stringify(ns)}.map((n) => m.isEditHeld ? m.isEditHeld(n) : m.editHolds.has(n)))`);
        await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-lamp', 'mm-desk']); return true;`); await frames(3);
        const both = await held(["mm-desk", "mm-lamp", "mm-chair"]);
        await page(`(await import('/lib/edit/selection.js')).set(['mm-chair']); return true;`); await frames(3);
        const after = await held(["mm-desk", "mm-lamp", "mm-chair"]);
        // a gizmo drag of the desk in flight, then P (the pivot tool): the desk is still what the handles move until the release
        await page(`(await import('/lib/edit/selection.js')).set(['mm-lamp', 'mm-desk']); return true;`);
        const on = await waitFor(`globalThis.__gizmo?.().attached != null`); await frames(2);
        const D0 = pose("mm-desk"), L0 = pose("mm-lamp"), n0 = myActs().length;
        await evalJson(`(() => { const c = globalThis.__gizmo().controls; c.dispatchEvent({ type: 'dragging-changed', value: true });
          return import('/lib/world.js').then((m) => { m.entities.get(globalThis.__gizmo().attached).position.x += 0.2; c.dispatchEvent({ type: 'objectChange' }); return true; }); })()`);
        await page(`(await import('/lib/edit/build.js')).setTool('pivot'); return true;`); await frames(3);
        const mid = await held(["mm-desk"]);
        await gizmoUp(); await frames(3); await caughtUp();
        await page(`(await import('/lib/edit/build.js')).setTool('move'); return true;`);
        check("MM77 held from demotion: with the lamp first and its desk selected, both (not the chair); with the chair selected instead, the chair alone; and a gizmo drag of the desk in flight keeps the desk held when the pivot tool is picked mid-drag",
          JSON.stringify(both) === "[true,true,false]" && JSON.stringify(after) === "[false,false,true]" && on && mid?.[0] === true, { both, after, on, mid });
        await waitDisk(() => myActs().length > n0, 3000); await putBack(n0, D0, L0); }
      { // a mesh ROTATE of the lamp led by the desk: the desk turns, the lamp rides (updateBuild's rotate branch moves the lead's object)
        await frame("mm-desk", 3);
        const at = rides ? await ownPress("mm-lamp", null) : null;
        await page(`(await import('/lib/edit/build.js')).setTool('rotate'); (await import('/lib/edit/selection.js')).set(['mm-lamp', 'mm-desk']); return true;`); await frames(2);
        const D0 = pose("mm-desk"), L0 = pose("mm-lamp"), Dq0 = qOf("mm-desk"), Lq0 = qOf("mm-lamp"), n0 = myActs().length;
        if (at) await gesture(at, [at[0] + 40, at[1]]);
        await waitDisk(() => myActs().length > n0, 4000); await frames(3); await caughtUp(); await onRecord("mm-desk"); await onRecord("mm-lamp"); await frames(3);
        const ids = wroteIds(n0);
        check("MM78 a mesh rotate of the lamp, its desk selected: the desk turns and the lamp rides it (the desk's turn written, the lamp's own turn and spot on the desk unchanged)",
          !!at && turnOf(qOf("mm-desk"), Dq0) > 0.05 && turnOf(qOf("mm-lamp"), Lq0) < 1e-6 && near(pose("mm-lamp"), L0) && ids.includes(NODE.get("mm-desk")) && !ids.includes(NODE.get("mm-lamp")),
          { at, Dq0, Dq1: qOf("mm-desk"), Lq0, Lq1: qOf("mm-lamp"), L1: pose("mm-lamp"), acts: actsSince(n0) });
        await page(`(await import('/lib/edit/build.js')).setTool('move'); return true;`);
        await putBack(n0, D0, L0); }
      { // Esc mid mesh drag led by the desk: the desk goes back where the log has it, nothing is written
        await frame("mm-desk", 3);
        const at = rides ? await ownPress("mm-lamp", null) : null;
        await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-lamp', 'mm-desk']); return true;`); await frames(2);
        const D0 = pose("mm-desk"), L0 = pose("mm-lamp"), n0 = myActs().length; let mid: any = null;
        if (at) await gesture(at, [at[0] + 40, at[1] + 10], async () => { mid = (await localOf(["mm-desk"]))?.[0]; await key("Escape"); });
        await frames(3); await caughtUp();
        const local = (await localOf(["mm-desk", "mm-lamp"])) ?? [];
        check("MM79 Esc mid mesh drag of the lamp led by its desk: the desk moved, then goes back where the log has it, the lamp on it, and nothing is written",
          !!at && !near(mid, D0) && near(local[0], D0) && near(local[1], L0) && near(pose("mm-desk"), D0) && near(pose("mm-lamp"), L0) && myActs().length === n0, { at, mid, local, D0, L0, acts: actsSince(n0) });
        await putBack(n0, D0, L0); }
    }
    await frame("mm-tbl", 1.5);
    // a put-back of the lead's geometry alone between the press and the arm moved nothing, so it doesn't drop the press (the press-drop
    // is for a put-back of the pose: the cold read of 2b97004ef)
    { const at62 = await evalJson(`__mmPress('mm-box', 'mm-tbl')`);
      await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`); await frames(2);
      const B0 = pose("mm-box"), T0 = pose("mm-tbl"), n62 = myActs().length;
      const d62 = at62 ? await gesture(at62, [at62[0] + 30, at62[1] + 10], undefined, { preArm: () => page(`(await import('/lib/base.js')).bus.emit('pose-revert', { id: 'mm-box', only: ['mesh'] }); return true;`) }) : null;
      await frames(3); await caughtUp();
      check("MM62 a put-back of the lead's geometry alone between the press and the arm doesn't drop the press: it arms", !!at62 && d62?.armed === true, { at62, d62 });
      if (myActs().length > n62) { await undo(); await waitDisk(() => near(pose("mm-box"), B0) && near(pose("mm-tbl"), T0)); }
      await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3); await settle(); }
    // the gizmo's drag frame redraws the other selected things' boxes too, as the mesh drag's does (gizmo.js onChange says
    // 'selection-moved'; the second cold read of 2b97004ef)
    { await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
      const on = await waitFor(`globalThis.__gizmo?.().attached === 'mm-box'`); await frames(2);
      const T0x = (await localOf(["mm-tbl"]))?.[0];
      await gizmoDrag("mm-box", 0.5); await frames(2);
      const mid = await boxesMid("mm-tbl"), T1x = (await localOf(["mm-tbl"]))?.[0];
      await key("Escape"); await frames(2); await gizmoUp(); await frames(3); await caughtUp();
      check("MM63 mid gizmo group drag, the follower's box is drawn where it now is", on && !near(T1x, T0x) && mid.boxes.some((b: number[]) => near(b, mid.at, 0.01)), { on, mid, T0x, T1x });
      await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3); await settle(); }
    // a put-back of the lead made while the Shift-press re-selects its group (before the arm takes its generation) drops the press,
    // as one before the travel does (the press-drop listens until the generation, not until 'armed'; the second cold read)
    { await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`); await frames(2);
      const atS = await evalJson(`__mmPress('mm-tbl', null)`), B0 = pose("mm-box"), T0 = pose("mm-tbl"), nS = myActs().length;
      const dS = atS ? await gesture(atS, [atS[0], atS[1] - 20], undefined, { shift: true, arms: false, preArm: () => page(`const { bus } = await import('/lib/base.js'); globalThis.__offS = bus.on('selection', () => { __offS(); bus.emit('pose-revert', { id: 'mm-tbl' }); }); return true;`) }) : 'nopress';
      await page(`globalThis.__offS?.(); delete globalThis.__offS; return true;`);   // unregistered whether or not the re-select fired
      await frames(3); await caughtUp();
      check("MM64 a put-back of the lead during the Shift-press's re-select drops the press: it never arms, nothing is written", !!atS && dS === null && myActs().length === nS, { atS, dS });
      if (myActs().length > nS) { await undo(); await waitDisk(() => near(pose("mm-box"), B0) && near(pose("mm-tbl"), T0)); }
      await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3); await settle(); }
    // someone else's live drag of a selected thing redraws its box (build.js's peer 'drag' handler says 'selection-moved'): bob drags
    // the table, a selected extra on this page, and ends at its record
    { await page(`(await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`); await frames(2);
      const T0 = (await localOf(["mm-tbl"]))?.[0];
      bob.send(JSON.stringify({ type: "drag", id: NODE.get("mm-tbl"), pos: [T0[0] + 0.6, T0[1], T0[2]], yaw: 0 }));
      const came = await waitFor(`import('/lib/world.js').then((m) => Math.abs(m.entities.get('mm-tbl').position.x - ${T0[0] + 0.6}) < 0.01)`, 4000); await frames(2);
      const mid = await boxesMid("mm-tbl");
      bob.send(JSON.stringify({ type: "drag", id: NODE.get("mm-tbl"), pos: T0, yaw: 0, end: true }));
      const back = await waitFor(`import('/lib/world.js').then((m) => Math.abs(m.entities.get('mm-tbl').position.x - ${T0[0]}) < 0.01)`, 4000); await frames(2);
      const last = await boxesMid("mm-tbl");   // the sample that ends the drag moves it too
      check("MM65 another person's live drag of a selected thing moves its box with it, to the last sample that ends it", came && back && mid.boxes.some((b: number[]) => near(b, mid.at, 0.01)) && last.boxes.some((b: number[]) => near(b, last.at, 0.01)), { came, back, mid, last, T0 });
      // the table where the log has it whatever bob's samples did, for the rows after this one (Winifred, review of 1ca0564a5, `14`)
      await page(`(await import('/lib/base.js')).bus.emit('pose-revert', { id: 'mm-tbl' }); return true;`);
      await onRecord("mm-tbl"); await frames(3); await settle(); }
    // a gizmo drag cancelled while the button is still down says so at once: the cancel's flash is not hidden under the drag's keys
    // until the release (bot #352, review of 400af0c51, `6`)
    { await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
      const on = await waitFor(`globalThis.__gizmo?.().attached === 'mm-box'`); await frames(2);
      await gizmoDrag("mm-box", 0.3); await frames(2); await watchBar(); await key("Escape"); await frames(2);
      const line = await barSaw();
      check("MM56 Esc with a gizmo handle still held: the status line says the drag was cancelled, not the drag's keys", on && line?.some((t) => /cancelled/.test(t)), { on, line });
      await gizmoUp(); await frames(3); await caughtUp(); await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3); }
    // a thing that turns by its own motion (a spin) can still be mesh-dragged: its pose changes every frame by itself, which is no
    // put-back, so the press arms as any press does (the cold read of the press-drop for bot `5`)
    { const sp = await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('set', { id: 'mm-chair', component: 'motion', value: { type: 'spin', degPerSec: 90 } })).ok;`);
      await waitFor(`import('/lib/net.js').then((m) => !!m.replica.st.entities['mm-chair']?.c?.motion)`); await frames(5);
      await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-chair']); return true;`); await frames(2);
      const at58 = await evalJson(`__mmPress('mm-chair', null)`), n58 = myActs().length, H0 = pose("mm-chair");
      // a few frames between the press and the travel, as a hand takes: the spin turns the chair meanwhile
      const drag58 = at58 ? await gesture(at58, [at58[0] + 30, at58[1] + 10], undefined, { preArm: () => frames(6) }) : null;
      await frames(3); await caughtUp();
      check("MM58 a thing turning by its motion (a spin) can still be mesh-dragged: the press arms", sp && !!at58 && drag58?.armed === true, { sp, at58, drag58 });
      if (myActs().length > n58) { await undo(); await waitDisk(() => near(pose("mm-chair"), H0)); }
      await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('delete', { id: 'mm-chair', component: 'motion' })).ok;`);
      await waitFor(`import('/lib/net.js').then((m) => !m.replica.st.entities['mm-chair']?.c?.motion)`);
      await onRecord("mm-chair"); await frames(3); await settle(); }
    // a press reads the lead's pose for its start; an older edit's refusal that puts the lead back between the press and the arm
    // must not let the drag start from the pose the refusal removed (bot #352, review of 400af0c51, `5`)
    { await page(`if (!globalThis.__reverts) { globalThis.__reverts = []; (await import('/lib/base.js')).bus.on('pose-revert', (e) => __reverts.push(e.id)); } (await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box']); return true;`);
      const lk = await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('set', { id: 'mm-box', component: 'lock', value: true })).ok;`);
      await waitFor(`import('/lib/net.js').then((m) => m.replica.st.entities['mm-box']?.c?.lock === true)`);
      const B0 = pose("mm-box"), T0 = pose("mm-tbl"), [X] = (await localOf(["mm-box"]))?.[0] ?? [];
      const ins = (v: number, o: any) => evalJson(`(globalThis.__editPanels().inspDo('ch:pos.x', ${v}, ${o ? JSON.stringify(o) : "undefined"}), true)`);
      await ins(X + 1, { live: true }); await ins(X + 1, null);
      const asked = await waitFor(`!!document.querySelector('#confirm-center [data-v="cancel"]')`, 6000);
      // lifted elsewhere meanwhile (as MM50), so a release from the stale start would be written, not asked about
      await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('delete', { id: 'mm-box', component: 'lock' })).ok;`);
      await waitFor(`import('/lib/net.js').then((m) => m.replica.st.entities['mm-box']?.c?.lock === undefined)`);
      const n57 = myActs().length;   // after the unlock, which is an act of mine too
      await page(`(await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`); await frames(2);
      const at57 = await evalJson(`__mmPress('mm-box', 'mm-tbl')`);
      let back: any = null;
      if (at57) await gesture(at57, [at57[0] + 30, at57[1] + 10], undefined, { arms: false, preArm: async () => {
        await cardArmed("MM57"); await evalJson(`(document.querySelector('#confirm-center [data-v="cancel"]')?.click(), true)`);
        await waitFor(`!document.querySelector('#confirm-center [data-v="cancel"]')`); await frames(3); back = (await localOf(["mm-box"]))?.[0]; } });
      await frames(3); await caughtUp();
      check("MM57 (setup) a panel's edit of the box waits on its lock question, the box previewed 1 m off; the group is pressed on the box, and the question is cancelled before the travel, putting the box back",
        lk && asked && !!at57 && near(back, B0), { lk, asked, at57, back, B0 });
      check("MM57 …the travel after it writes nothing from the press's stale start: the box and the table stay where the log has them",
        myActs().length === n57 && near(pose("mm-box"), B0) && near(pose("mm-tbl"), T0) && near((await localOf(["mm-box"]))?.[0], B0), { acts: actsSince(n57), box: pose("mm-box"), B0 });
      if (myActs().length > n57) { await undo(); await waitDisk(() => near(pose("mm-box"), B0) && near(pose("mm-tbl"), T0)); }
      await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3); await settle(); }

    // the mesh release poses the followers once more before it writes them, as the gizmo's does (#352 D2), in the drag's own
    // gesture: a follower's object put back at the fold's pose since the last frame (here by a pose-revert, as a swapped object
    // stands) and released in the same turn is written where the drag put it, moved, turned or sized, not where it started
    const tfOf = (n: string) => disk().entities[NODE.get(n)]?.c.transform ?? {};
    const qAngle = (a: number[], b: number[]) => 2 * Math.acos(Math.min(1, Math.abs(a.reduce((t, v, i) => t + v * b[i], 0))));
    const sc = (t: any) => (Array.isArray(t.scale) ? t.scale : [t.scale ?? 1, t.scale ?? 1, t.scale ?? 1]);
    for (const tool of ["move", "rotate", "scale"]) {
      const row = tool === "move" ? "MM46" : `MM46 ${tool}`;
      const atR = await evalJson(`__mmPress('mm-box', 'mm-tbl')`);
      check(`${row} (setup) a press point on the box over the table`, !!atR, { atR });
      if (!atR) continue;
      await page(`(await import('/lib/edit/build.js')).setTool('${tool}'); (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
      const B0 = pose("mm-box"), T0 = pose("mm-tbl"), Bt = tfOf("mm-box"), Tt = tfOf("mm-tbl"), n0 = myActs().length, to = [atR[0] + 30, atR[1] + 10];
      await evalJson(`import('/lib/core.js').then((m) => (m.canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: ${atR[0]}, clientY: ${atR[1]} })), true))`);
      await evalJson(`(dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: ${atR[0] + 6}, clientY: ${atR[1]} })), true)`);
      const armed = await waitFor(`globalThis.__buildDrag?.()?.armed === true`); await frames(3);
      await evalJson(`(dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: ${to[0]}, clientY: ${to[1]} })), true)`); await frames(3);
      await page(`(await import('/lib/base.js')).bus.emit('pose-revert', { id: 'mm-tbl' }); dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: ${to[0]}, clientY: ${to[1]} })); return true;`);
      await waitDisk(() => myActs().length === n0 + 1, 4000); await caughtUp();
      const B1 = tfOf("mm-box"), T1 = tfOf("mm-tbl");
      let ok = false, got: any = {};
      if (tool === "move") { const dB = B1.pos?.map((v: number, i: number) => v - Bt.pos[i]), dT = T1.pos?.map((v: number, i: number) => v - Tt.pos[i]); got = { dB, dT }; ok = !near(pose("mm-box"), B0) && near(dT, dB); }
      else if (tool === "rotate") { const aB = qAngle(Bt.q ?? [0, 0, 0, 1], B1.q ?? [0, 0, 0, 1]), aT = qAngle(Tt.q ?? [0, 0, 0, 1], T1.q ?? [0, 0, 0, 1]); got = { aB, aT }; ok = aB > 0.01 && Math.abs(aT - aB) < 0.01; }
      else { const rB = sc(B1).map((v: number, i: number) => v / sc(Bt)[i]), rT = sc(T1).map((v: number, i: number) => v / sc(Tt)[i]); got = { rB, rT }; ok = rB.some((v: number) => Math.abs(v - 1) > 0.01) && near(rT, rB); }
      check(`${row} a follower put back at the fold's pose in the release's own turn is written where the ${tool} put it: one act, the same ${tool} as the box`,
        armed && myActs().length === n0 + 1 && ok, { armed, acts: actsSince(n0), ...got });
      if (myActs().length > n0) { await undo(); await waitDisk(() => near(pose("mm-box"), B0) && near(pose("mm-tbl"), T0)); await waitDisk(() => JSON.stringify(tfOf("mm-tbl")) === JSON.stringify(Tt)); }
      await page(`(await import('/lib/edit/build.js')).setTool('move'); return true;`);
      await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3); await settle();
    }

    // the gizmo's side of MM43: a group gizmo drag held past a flash's 3.5 s, the kid (drawn off its carrier) left out, still
    // says so beside the keys. Esc then cancels it, so nothing is written (bot #352 r5 `1`)
    { await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl', 'mm-kid']); return true;`);
      const on = await waitFor(`globalThis.__gizmo?.().attached === 'mm-box'`);
      const B0 = pose("mm-box"), T0 = pose("mm-tbl"), n0 = myActs().length;
      await gizmoDrag("mm-box", 0.5); await frames(2);
      await pause("the gizmo held past a flash's 3.5 s: the elapsed time is what MM44 tests", 3700);
      const held = await statusLine();
      await key("Escape"); await frames(2); await gizmoUp(); await frames(3); await caughtUp();
      check("MM44 a gizmo group drag held 3.7 s with a selected thing left out still says so on the status line, beside the drag's keys",
        on && held?.shown === "keys" && /can't move this way/.test(held?.text ?? "") && /Esc/.test(held?.text ?? ""), { on, held });
      check("MM44 …and Esc then wrote nothing", myActs().length === n0 && near(pose("mm-box"), B0) && near(pose("mm-tbl"), T0), { acts: actsSince(n0) });
      await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3);
    }
    // the generation check through the gizmo: a group mesh drag asks the lock question; a newer gizmo drag of the box arms;
    // cancelling the question puts the table back, never the box the gizmo holds, and the gizmo's release writes the box
    { const atL = await evalJson(`__mmPress('mm-box', 'mm-tbl')`);
      const lk = atL && await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('set', { id: 'mm-tbl', component: 'lock', value: true })).ok;`);
      await waitFor(`import('/lib/net.js').then((m) => m.replica.st.entities['mm-tbl']?.c?.lock === true)`);
      await page(`if (!globalThis.__reverts) { globalThis.__reverts = []; (await import('/lib/base.js')).bus.on('pose-revert', (e) => __reverts.push(e.id)); } (await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
      const B0 = pose("mm-box"), T0 = pose("mm-tbl"), n0 = myActs().length;
      if (atL) await gesture(atL, [atL[0] + 30, atL[1] + 10]);
      const asked = await waitFor(`!!document.querySelector('#confirm-center [data-v="cancel"]')`, 6000);
      await page(`(await import('/lib/edit/selection.js')).set(['mm-box']); return true;`);
      const on = await waitFor(`globalThis.__gizmo?.().attached === 'mm-box'`);
      check("MM24 (setup) the table locked, the group release asks the lock question, and the gizmo is on the box alone", !!atL && lk && asked && on, { atL, lk, asked, on });
      await gizmoDrag("mm-box", 0.5); await frames(2);
      const rv0 = await evalJson(`__reverts.length`), d0 = bobDrags.length;
      await cardArmed("MM24");
      await evalJson(`(document.querySelector('#confirm-center [data-v="cancel"]')?.click(), true)`);
      await frames(3); await caughtUp();
      const reverts = await evalJson(`__reverts.slice(${rv0})`), backs = bobDrags.slice(d0).filter((m) => m.id === NODE.get("mm-box") && near(m.pos, B0));
      check("MM24 a lock question cancelled while a newer GIZMO drag holds the box puts the table back, not the box (here or to bob)",
        reverts.includes(NODE.get("mm-tbl")) && !reverts.includes(NODE.get("mm-box")) && backs.length === 0, { reverts, backs: backs.length });
      await gizmoUp();
      await waitDisk(() => myActs().length === n0 + 1, 4000); await waitDisk(() => !near(pose("mm-box"), B0), 3000);
      check("MM24 …and the gizmo's release writes the box alone (one act), the table where the log has it", myActs().length === n0 + 1 && !near(pose("mm-box"), B0) && near(pose("mm-tbl"), T0), { acts: actsSince(n0), B: pose("mm-box"), T: pose("mm-tbl") });
      if (myActs().length === n0 + 1) { await undo(); await waitDisk(() => near(pose("mm-box"), B0)); }
      await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('delete', { id: 'mm-tbl', component: 'lock' })).ok;`);
      await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3); await settle();
    }
    // Winifred's trace (#352, point 5): a panel's edit of the box is out with no final answer (its lock question is up) and the
    // box is previewed off its record; the group (box leading, table following) arms on that preview and the gizmo moves it;
    // then the panel's edit is refused. The gizmo holds the box, newer, so nothing puts it back, and the release writes what
    // the screen showed (the box from its preview, the table by the gizmo's move alone), accepted (cold read, round 7)
    { await page(`if (!globalThis.__reverts) { globalThis.__reverts = []; (await import('/lib/base.js')).bus.on('pose-revert', (e) => __reverts.push(e.id)); } (await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box']); return true;`);
      const lk = await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('set', { id: 'mm-box', component: 'lock', value: true })).ok;`);
      await waitFor(`import('/lib/net.js').then((m) => m.replica.st.entities['mm-box']?.c?.lock === true)`);
      const B0 = pose("mm-box"), T0 = pose("mm-tbl"), [X] = (await localOf(["mm-box"]))?.[0] ?? [];
      const ins = (v: number, o: any) => evalJson(`(globalThis.__editPanels().inspDo('ch:pos.x', ${v}, ${o ? JSON.stringify(o) : "undefined"}), true)`);
      await ins(X + 1, { live: true }); await ins(X + 1, null);   // the panel's release: sent, refused `locked`, its question up
      const asked = await waitFor(`!!document.querySelector('#confirm-center [data-v="cancel"]')`, 6000);
      await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('delete', { id: 'mm-box', component: 'lock' })).ok;`);   // lifted elsewhere meanwhile
      await waitFor(`import('/lib/net.js').then((m) => m.replica.st.entities['mm-box']?.c?.lock === undefined)`); await onRecord("mm-box");
      await page(`(await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
      const on = await waitFor(`globalThis.__gizmo?.().attached === 'mm-box'`); await frames(2);
      const atArm = await localOf(["mm-box", "mm-tbl"]), n0 = myActs().length;
      check("MM50 (setup) the panel's edit waits on its question, the box previewed 1 m off its record, the group on the gizmo",
        lk && asked && on && Math.abs(atArm?.[0]?.[0] - (B0[0] + 1)) < 0.01 && near(pose("mm-box"), B0), { lk, asked, on, atArm, B0 });
      await gizmoDrag("mm-box", 0.5); await frames(3);
      const moved = await localOf(["mm-box", "mm-tbl"]);
      const rv0 = await evalJson(`__reverts.length`);
      await cardArmed("MM50");
      await evalJson(`(document.querySelector('#confirm-center [data-v="cancel"]')?.click(), true)`);   // the panel's edit, refused late
      await frames(3); await caughtUp();
      const reverts = await evalJson(`__reverts.slice(${rv0})`), shown = await localOf(["mm-box", "mm-tbl"]);
      check("MM50 the panel's late refusal puts nothing back: the gizmo holds the box, and the group stays where the screen shows it",
        !reverts.includes(NODE.get("mm-box")) && !reverts.includes(NODE.get("mm-tbl")) && near(shown?.[0], moved?.[0]) && near(shown?.[1], moved?.[1]), { reverts, moved, shown });
      await gizmoUp();
      await waitDisk(() => myActs().length === n0 + 1, 4000); await caughtUp();
      const Bx = pose("mm-box"), Tx = pose("mm-tbl");
      check("MM50 …and the release, unmoved since, writes what the screen showed, accepted as one act: the box at its preview + 0.5, the table + 0.5",
        myActs().length === n0 + 1 && near(Bx, shown?.[0]) && near(Tx, shown?.[1]) && Math.abs(Bx[0] - (B0[0] + 1.5)) < 0.01 && Math.abs(Tx[0] - (T0[0] + 0.5)) < 0.01,
        { acts: actsSince(n0), Bx, Tx, shown, B0, T0 });
      if (myActs().length > n0) { await undo(); await waitDisk(() => near(pose("mm-box"), B0) && near(pose("mm-tbl"), T0)); }
      await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3); await settle();
    }
    // MM50's trace with a gizmo press that never moves: the release writes nothing, and the box goes back where the log has it,
    // as the mesh drag's does (a no-move release must not make the refused preview durable; bot review of f60a13524, `4`)
    { await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box']); return true;`);
      const lk = await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('set', { id: 'mm-box', component: 'lock', value: true })).ok;`);
      await waitFor(`import('/lib/net.js').then((m) => m.replica.st.entities['mm-box']?.c?.lock === true)`);
      const B0 = pose("mm-box"), [X] = (await localOf(["mm-box"]))?.[0] ?? [];
      const ins = (v: number, o: any) => evalJson(`(globalThis.__editPanels().inspDo('ch:pos.x', ${v}, ${o ? JSON.stringify(o) : "undefined"}), true)`);
      await ins(X + 1, { live: true }); await ins(X + 1, null);
      const asked = await waitFor(`!!document.querySelector('#confirm-center [data-v="cancel"]')`, 6000);
      await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('delete', { id: 'mm-box', component: 'lock' })).ok;`);
      await waitFor(`import('/lib/net.js').then((m) => m.replica.st.entities['mm-box']?.c?.lock === undefined)`); await onRecord("mm-box");
      const on = await waitFor(`globalThis.__gizmo?.().attached === 'mm-box'`); await frames(2);
      const atArm = (await localOf(["mm-box"]))?.[0], n0 = myActs().length;
      await evalJson(`(globalThis.__gizmo().controls.dispatchEvent({ type: 'dragging-changed', value: true }), true)`); await frames(2);   // pressed, never moved
      await cardArmed("MM80");
      await evalJson(`(document.querySelector('#confirm-center [data-v="cancel"]')?.click(), true)`); await frames(3); await caughtUp();
      await gizmoUp(); await frames(3); await caughtUp(); await onRecord("mm-box"); await frames(3);
      const shown = (await localOf(["mm-box"]))?.[0];
      check("MM80 a gizmo press that never moves, released after an older edit's late refusal: nothing written, and the box back where the log has it (not left at the refused preview)",
        lk && asked && on && Math.abs(atArm?.[0] - (B0[0] + 1)) < 0.01 && myActs().length === n0 && near(pose("mm-box"), B0) && near(shown, B0), { lk, asked, on, atArm, B0, shown, disk: pose("mm-box"), acts: actsSince(n0) });
      if (myActs().length > n0) { await undo(); await waitDisk(() => near(pose("mm-box"), B0)); }
      await onRecord("mm-box"); await frames(3); await settle();
    }
    // the gizmo's releases that sent a request (gizmo.js emits 'gizmo-release' as it sends), counted from the page
    const gzReleases = () => page(`if (!globalThis.__gzRel) { globalThis.__gzRel = { n: 0 }; (await import('/lib/base.js')).bus.on('gizmo-release', () => __gzRel.n++); } return __gzRel.n;`);
    // a gizmo move of a few millimetres is a move: written, as on main (Winifred, review of aed2465c3: a "never moved" floor dropped it)
    { await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box']); return true;`);
      const on = await waitFor(`globalThis.__gizmo?.().attached === 'mm-box'`); await frames(2);
      const B0 = pose("mm-box"), n0 = myActs().length;
      await gizmoDrag("mm-box", 0.003); await frames(2); await gizmoUp(); await waitDisk(() => myActs().length > n0, 4000); await caughtUp();
      const B1 = pose("mm-box");
      check("MM82 a 3 mm gizmo move of the box is written: one act, the box 3 mm along x", on && myActs().length === n0 + 1 && !!B1 && Math.abs(B1[0] - B0[0] - 0.003) < 1e-4, { on, B0, B1, acts: actsSince(n0) });
      if (myActs().length > n0) { await undo(); await waitDisk(() => near(pose("mm-box"), B0, 1e-4)); }
      await onRecord("mm-box"); await frames(3); }
    // a gizmo press that never moves leaves an older edit's preview, still waiting on its lock question, to that edit: nothing put
    // back, nothing written; the question's own answer decides (the cold read of aed2465c3)
    { await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box']); return true;`);
      const lk = await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('set', { id: 'mm-box', component: 'lock', value: true })).ok;`);
      await waitFor(`import('/lib/net.js').then((m) => m.replica.st.entities['mm-box']?.c?.lock === true)`);
      const B0 = pose("mm-box"), [X] = (await localOf(["mm-box"]))?.[0] ?? [];
      const ins = (v: number, o: any) => evalJson(`(globalThis.__editPanels().inspDo('ch:pos.x', ${v}, ${o ? JSON.stringify(o) : "undefined"}), true)`);
      await ins(X + 1, { live: true }); await ins(X + 1, null);
      const asked = await waitFor(`!!document.querySelector('#confirm-center [data-v="cancel"]')`, 6000);
      const on = await waitFor(`globalThis.__gizmo?.().attached === 'mm-box'`); await frames(2);
      const n0 = myActs().length, g0 = await gzReleases();
      await evalJson(`(globalThis.__gizmo().controls.dispatchEvent({ type: 'dragging-changed', value: true }), true)`); await frames(3);   // pressed, never moved
      await gizmoUp(); await frames(3); await caughtUp(); const sent83 = (await gzReleases()) - g0;
      const shown = (await localOf(["mm-box"]))?.[0], still = await evalJson(`!!document.querySelector('#confirm-center [data-v="cancel"]')`);
      check("MM83 a gizmo press that never moves, over an older edit's preview still waiting on its lock question: the preview stays (1 m off the record), the question stays up, nothing is written",
        lk && asked && on && Math.abs(shown?.[0] - (X + 1)) < 0.01 && still && myActs().length === n0 && sent83 === 0, { lk, asked, on, X, shown, still, sent83, acts: actsSince(n0) });
      if (still) { await cardArmed("MM83"); await evalJson(`(document.querySelector('#confirm-center [data-v="cancel"]')?.click(), true)`); }
      await waitFor(`!document.querySelector('#confirm-center [data-v="cancel"]')`); await frames(3);
      await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('delete', { id: 'mm-box', component: 'lock' })).ok;`);
      await waitFor(`import('/lib/net.js').then((m) => m.replica.st.entities['mm-box']?.c?.lock === undefined)`);
      if (myActs().length > n0) { await undo(); await waitDisk(() => near(pose("mm-box"), B0)); }
      await onRecord("mm-box"); await frames(3); await settle(); }
    // TransformControls says objectChange on every pointermove of a held handle, the pose unchanged too (a Ctrl-snapped turn
    // wobbling under its 5° step): that is not a move. A press whose only objectChange leaves the box where it was writes nothing
    // (MM84), and holds nothing, so an older edit's late refusal still puts its preview back (MM85) (cold read of abcad3d6b)
    const stillChange = () => evalJson(`(() => { const c = globalThis.__gizmo().controls; c.dispatchEvent({ type: 'dragging-changed', value: true }); c.dispatchEvent({ type: 'objectChange' }); return true; })()`);
    { await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box']); return true;`);
      const on = await waitFor(`globalThis.__gizmo?.().attached === 'mm-box'`); await frames(2);
      const B0 = pose("mm-box"), n0 = myActs().length, g0 = await gzReleases();
      await stillChange(); await frames(3); await gizmoUp(); await frames(3); await caughtUp();
      const sent = (await gzReleases()) - g0;
      check("MM84 a gizmo press whose only objectChange leaves the box where it was (a snapped handle's wobble) sends nothing and writes nothing", on && sent === 0 && myActs().length === n0, { on, sent, acts: actsSince(n0) });
      if (myActs().length > n0) { await undo(); await waitDisk(() => near(pose("mm-box"), B0)); }
      await onRecord("mm-box"); await frames(3); }
    { await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box']); return true;`);
      const lk = await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('set', { id: 'mm-box', component: 'lock', value: true })).ok;`);
      await waitFor(`import('/lib/net.js').then((m) => m.replica.st.entities['mm-box']?.c?.lock === true)`);
      const B0 = pose("mm-box"), [X] = (await localOf(["mm-box"]))?.[0] ?? [];
      const ins = (v: number, o: any) => evalJson(`(globalThis.__editPanels().inspDo('ch:pos.x', ${v}, ${o ? JSON.stringify(o) : "undefined"}), true)`);
      await ins(X + 1, { live: true }); await ins(X + 1, null);
      const asked = await waitFor(`!!document.querySelector('#confirm-center [data-v="cancel"]')`, 6000);
      const on = await waitFor(`globalThis.__gizmo?.().attached === 'mm-box'`); await frames(2);
      const n0 = myActs().length, g0 = await gzReleases();
      await stillChange(); await frames(3);
      await cardArmed("MM85"); await evalJson(`(document.querySelector('#confirm-center [data-v="cancel"]')?.click(), true)`);
      await frames(3); await caughtUp(); await frames(3);
      const held = (await localOf(["mm-box"]))?.[0];
      await gizmoUp(); await frames(3); await caughtUp();
      const sent = (await gzReleases()) - g0, after = (await localOf(["mm-box"]))?.[0];
      check("MM85 over an Inspector edit waiting on its lock question, a gizmo press whose only objectChange moves nothing holds nothing: Cancel puts the preview back to the record (x as logged, not +1 m), and the release sends nothing",
        lk && asked && on && Math.abs(held?.[0] - X) < 0.01 && Math.abs(after?.[0] - X) < 0.01 && sent === 0 && myActs().length === n0, { lk, asked, on, X, held, after, sent, acts: actsSince(n0) });
      for (let k = 0; k < 2 && await evalJson(`!!document.querySelector('#confirm-center [data-v="cancel"]')`); k++) { await cardArmed("MM85 cleanup"); await evalJson(`(document.querySelector('#confirm-center [data-v="cancel"]')?.click(), true)`); await frames(3); }
      await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('delete', { id: 'mm-box', component: 'lock' })).ok;`);
      await waitFor(`import('/lib/net.js').then((m) => m.replica.st.entities['mm-box']?.c?.lock === undefined)`);
      if (myActs().length > n0) { await undo(); await waitDisk(() => near(pose("mm-box"), B0)); }
      await onRecord("mm-box"); await frames(3); await settle(); }
    // the realizer puts back only what a put-back names (fresh reader of d76c9fc41): an older move of a mesh cube, refused while
    // a scrub of its size is in hand, puts the move back and leaves the scrubbed geometry; the scrub's own end puts that back
    { const B = pose("mm-box"); NAMES.push("mm-cube");
      const made = await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('create', { id: 'mm-cube', components: { transform: { pos: ${JSON.stringify([B[0], B[1], B[2] + 3])}, q: [0, 0, 0, 1] }, mesh: { shape: 'box', size: [1, 1, 1] } } })).ok;`);
      NODE.set("mm-cube", await evalJson(`'mm-cube'`));
      const drew = made && await waitFor(`import('/lib/world.js').then((m) => { const o = m.entities.get('mm-cube'); return !!o && o.children.length > 0; })`, 12000);
      const width = () => evalJson(`Promise.all([import('/lib/core.js'), import('/lib/world.js')]).then(([c, w]) => { const b = new c.THREE.Box3().setFromObject(w.entities.get('mm-cube')); return b.isEmpty() ? null : +(b.max.x - b.min.x).toFixed(3); })`);
      const lk = await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('set', { id: 'mm-cube', component: 'lock', value: true })).ok;`);
      await waitFor(`import('/lib/net.js').then((m) => m.replica.st.entities['mm-cube']?.c?.lock === true)`);
      const C0 = pose("mm-cube"), w0 = await width(), n0 = myActs().length;
      await page(`const W = await import('/lib/edit/writes.js'); const OP = await import('/shared/requests.js'); const t = (await import('/lib/net.js')).replica.st.entities['mm-cube'].c.transform;
        globalThis.__olderCube = W.sendOps([OP.set('mm-cube', 'transform', { ...t, pos: [t.pos[0] + 2, t.pos[1], t.pos[2]] })], { what: 'move the cube' }); return true;`);
      const asked = await waitFor(`!!document.querySelector('#confirm-center [data-v="cancel"]')`, 6000);
      const size = (x: number, o: any) => page(`(await import('/lib/edit/inspect.js')).commitEdit('mm-cube', 'mesh.size.x', ${x}, ${JSON.stringify(o)}); return true;`);
      await size(2, { live: true }); await frames(2);
      const wScrub = await width();
      check("MM52 (setup) a locked mesh cube 1 m wide, an older move of it waiting on its lock question, a scrub of its size x to 2 m in hand",
        drew && lk && asked && Math.abs(w0 - 1) < 0.01 && Math.abs(wScrub - 2) < 0.01, { made, drew, lk, asked, w0, wScrub });
      await cardArmed("MM52");
      await evalJson(`(document.querySelector('#confirm-center [data-v="cancel"]').click(), true)`); await evalJson(`globalThis.__olderCube.then(() => true)`); await frames(3);
      const wMid = await width(), at = (await localOf(["mm-cube"]))?.[0];
      check("MM52 the older move's refusal puts the move back but not the geometry: the cube stays 2 m wide, where the scrub drew it",
        Math.abs(wMid - 2) < 0.01 && near(at, C0), { wMid, at, C0 });
      await size(1, { live: true, end: true }); await frames(3);
      const wEnd = await width();
      check("MM52 …and the scrub's end, writing nothing, puts the geometry back: 1 m wide", Math.abs(wEnd - 1) < 0.01 && myActs().length === n0, { wEnd, acts: actsSince(n0) });
      // a gizmo drag cancelled with Esc, its handle still held, holds the cube's transform where the log has it on every move of the
      // handle; a newer scrub of its size owns the geometry, and that hold must not put it back (fresh reader: gizmo.js's cancelled pose-revert)
      await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-cube']); return true;`);
      const onCube = await waitFor(`globalThis.__gizmo?.().attached === 'mm-cube'`); await frames(2);
      await gizmoDrag("mm-cube", 0.5); await frames(2); await key("Escape"); await frames(2);
      await size(2, { live: true }); await frames(2);
      await evalJson(`import('/lib/world.js').then((m) => { m.entities.get('mm-cube').position.x += 0.3; globalThis.__gizmo().controls.dispatchEvent({ type: 'objectChange' }); return true; })`); await frames(2);
      const wHeld = await width(), atHeld = (await localOf(["mm-cube"]))?.[0];
      check("MM53 a cancelled gizmo drag whose handle moves holds the cube where the log has it, but leaves the geometry a newer size scrub draws: 2 m wide",
        onCube && Math.abs(wHeld - 2) < 0.01 && near(atHeld, C0), { onCube, wHeld, atHeld, C0 });
      await size(1, { live: true, end: true }); await gizmoUp(); await frames(3);
      await page(`const m = await import('/lib/net.js'); await m.sendRequest('delete', { id: 'mm-cube', component: 'lock' }); return (await m.sendRequest('delete', { id: 'mm-cube' })).ok;`);
      await waitFor(`import('/lib/world.js').then((m) => !m.entities.get('mm-cube'))`); await frames(3); await settle(); }
    // a newer drag that writes nothing (armed, released within 5 mm: the `same` release) still took the box from the older
    // drag's refusal: it must put the box back itself, or the box stays at the older drag's unwritten pose (#352 review, Fable)
    { const atN = await evalJson(`__mmPress('mm-box', 'mm-tbl')`);
      const lk = atN && await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('set', { id: 'mm-tbl', component: 'lock', value: true })).ok;`);
      await waitFor(`import('/lib/net.js').then((m) => m.replica.st.entities['mm-tbl']?.c?.lock === true)`);
      await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
      const B0 = pose("mm-box"), T0 = pose("mm-tbl"), n0 = myActs().length;
      if (atN) await gesture(atN, [atN[0] + 30, atN[1] + 10]);
      const asked = await waitFor(`!!document.querySelector('#confirm-center [data-v="cancel"]')`, 6000);
      await page(`(await import('/lib/edit/selection.js')).set(['mm-box']); return true;`);
      const atM = (await evalJson(`__mmPress('mm-box', null)`)) ?? atN;
      const held = await localOf(["mm-box"]);
      // press, travel past the slop (it arms and holds the box), release: in one turn, so no frame moves the box between
      const armed = await evalJson(`import('/lib/core.js').then((m) => { m.canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: ${atM?.[0]}, clientY: ${atM?.[1]} }));
        dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: ${atM?.[0] + 6}, clientY: ${atM?.[1]} })); const a = globalThis.__buildDrag?.()?.armed === true;
        dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: ${atM?.[0] + 6}, clientY: ${atM?.[1]} })); return a; })`);
      check("MM27 (setup) the table locked, the group release asks the lock question, the box left moved, and a newer drag of the box arms",
        !!atN && lk && asked && !near(held?.[0], B0) && armed, { asked, held, B0, armed });
      await cardArmed("MM27");
      await evalJson(`(document.querySelector('#confirm-center [data-v="cancel"]')?.click(), true)`);
      await frames(3); await caughtUp();
      const local = await localOf(["mm-box", "mm-tbl"]);
      check("MM27 a newer drag released where it began writes nothing and leaves nothing at the older drag's pose: the box and the table back where the log has them",
        myActs().length === n0 && near(local?.[0], B0) && near(local?.[1], T0) && near(pose("mm-box"), B0) && near(pose("mm-tbl"), T0), { local, B0, T0, acts: actsSince(n0) });
      await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('delete', { id: 'mm-tbl', component: 'lock' })).ok;`);
      await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3); await settle();
    }

    // a switch to the pivot tool mid-way through a gizmo drag doesn't take it over: the drag stays the move it began as (as a
    // mesh drag's does, MM7), so the box and the table land moved as one act, and no pivot is written from a proxy it never rode
    await frame("mm-tbl", 1.5);
    await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
    check("MM (setup) the gizmo is on the box", await waitFor(`globalThis.__gizmo?.().attached === 'mm-box'`), await evalJson(`globalThis.__gizmo?.().attached ?? null`));
    { const B0 = pose("mm-box"), T0 = pose("mm-tbl"), n0 = myActs().length, d0 = bobDrags.length;
      await evalJson(`(() => { const c = globalThis.__gizmo().controls; c.dispatchEvent({ type: 'dragging-changed', value: true });
        return import('/lib/world.js').then((m) => { m.entities.get('mm-box').position.x += 1; c.dispatchEvent({ type: 'objectChange' }); return true; }); })()`);
      await page(`(await import('/lib/edit/build.js')).setTool('pivot'); globalThis.__gizmo().controls.dispatchEvent({ type: 'dragging-changed', value: false }); return true;`);
      await waitDisk(() => myActs().length > n0, 4000); await waitDisk(() => !near(pose("mm-tbl"), T0), 3000);
      const acts = myActs().slice(n0).map((x) => x.e), reqs = acts[0]?.verb === "batch" ? acts[0].body.args.requests : [];
      const moved = (a: any, b: any) => !!a && !!b && Math.abs(b[0] - a[0] - 1) < 0.01 && Math.abs(b[1] - a[1]) < 0.01 && Math.abs(b[2] - a[2]) < 0.01;
      check("MM8 a gizmo drag the pivot tool is switched to mid-way stays a move: ONE act moving the box and the table by its 1 m, no pivot written",
        acts.length === 1 && reqs.length === 2 && reqs.every((r: any) => r.args?.component === "transform") && moved(B0, pose("mm-box")) && moved(T0, pose("mm-tbl")) && !disk().entities[NODE.get("mm-box")]?.c.pivot,
        { acts: actsSince(n0), B0, B: pose("mm-box"), T0, T: pose("mm-tbl"), pivot: disk().entities[NODE.get("mm-box")]?.c.pivot ?? null });
      await caughtUp(); const ends8 = lastEnds(["mm-box", "mm-tbl"], d0);
      check("MM8 …and the gizmo group release ends every claim, the lead's with the followers' (bob's last sample of each ends the drag)", ends8["mm-box"] && ends8["mm-tbl"], ends8);
      await page(`(await import('/lib/edit/build.js')).setTool('move'); return true;`);
      if (acts.length === 1) { await undo(); await waitDisk(() => near(pose("mm-box"), B0) && near(pose("mm-tbl"), T0)); }
    }
    await page(`(await import('/lib/edit/build.js')).setTool('move'); return true;`);

    // a follower's object swapped mid gizmo drag (a tier change, a demotion or a load finishing makes a fresh object at the
    // fold's pose: realize/models.js exempts only what world.js isEditHeld says is held), then a pause and a release with no objectChange
    // between: the release must write the follower where the drag put it, not where its fresh object stands (#352 review D2)
    { await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3);
      await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
      const on = await waitFor(`globalThis.__gizmo?.().attached === 'mm-box'`);
      const B0 = pose("mm-box"), T0 = pose("mm-tbl"), n0 = myActs().length;
      await gizmoDrag("mm-box", 1); await frames(2);
      // the swap, as models.js makes it: a fresh object at the fold's pose takes the table's place in `entities`
      const swapped = await page(`const { THREE, scene } = await import('/lib/core.js'); const w = await import('/lib/world.js'); const net = await import('/lib/net.js');
        const o = w.entities.get('mm-tbl'), t = net.replica.st.entities['mm-tbl'].c.transform, n = new THREE.Object3D();
        n.userData.entityId = o.userData.entityId; n.position.fromArray(t.pos); if (t.q) n.quaternion.fromArray(t.q); if (t.scale != null) n.scale.fromArray([].concat(t.scale).length === 3 ? t.scale : [t.scale, t.scale, t.scale]);
        scene.add(n); n.updateMatrixWorld(true); w.entities.set('mm-tbl', n); globalThis.__mmSwap = { o, n }; return n.position.toArray();`);
      await frames(4);   // the pause: the gizmo held still, no objectChange
      // release, then the real object back in its place (the fold's answer moves it to whatever was written)
      await page(`globalThis.__gizmo().controls.dispatchEvent({ type: 'dragging-changed', value: false }); const { scene } = await import('/lib/core.js'); const w = await import('/lib/world.js');
        const { o, n } = globalThis.__mmSwap; scene.remove(n); w.entities.set('mm-tbl', o); delete globalThis.__mmSwap; return true;`);
      await waitDisk(() => myActs().length > n0, 4000); await caughtUp();
      const moved = (a: any, b: any) => !!a && !!b && Math.abs(b[0] - a[0] - 1) < 0.01 && Math.abs(b[1] - a[1]) < 0.01 && Math.abs(b[2] - a[2]) < 0.01;
      check("MM29 (setup) the gizmo on the box with the table following, and the table's object swapped for a fresh one at the fold's pose", on && near(swapped, T0), { on, swapped, T0 });
      check("MM29 a gizmo release after a follower's object was swapped mid-drag writes the follower where the drag put it: ONE act moving the box and the table by its 1 m",
        myActs().length === n0 + 1 && moved(B0, pose("mm-box")) && moved(T0, pose("mm-tbl")), { acts: actsSince(n0), B0, B: pose("mm-box"), T0, T: pose("mm-tbl") });
      if (myActs().length === n0 + 1) { await undo(); await waitDisk(() => near(pose("mm-box"), B0) && near(pose("mm-tbl"), T0)); }
      await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3);
    }

    // a single-thing gizmo release ends its claim too, as a group's does (MM8): bob's last sample of it ends the drag
    { await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box']); return true;`);
      const on = await waitFor(`globalThis.__gizmo?.().attached === 'mm-box'`);
      const B0 = pose("mm-box"), n0 = myActs().length, d0 = bobDrags.length;
      await gizmoDrag("mm-box", 0.5); await frames(2); await gizmoUp();
      await waitDisk(() => myActs().length === n0 + 1, 4000); await caughtUp();
      const e26 = lastEnds(["mm-box"], d0);
      check("MM26 a single-thing gizmo release (the box alone) ends its claim: bob's last sample of it ends the drag", on && myActs().length === n0 + 1 && e26["mm-box"], { on, e26, acts: actsSince(n0) });
      if (myActs().length === n0 + 1) { await undo(); await waitDisk(() => near(pose("mm-box"), B0)); }
      await onRecord("mm-box"); await frames(3);
    }

    // a gizmo release the lead can't write (a non-number position: editOps refuses it before anything is sent) puts back the
    // lead AND the followers, as every gizmo exit does (one abort): nothing half-left where the drag had it
    await frame("mm-tbl", 1.5);
    { await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
      const on = await waitFor(`globalThis.__gizmo?.().attached === 'mm-box'`);
      const B0 = pose("mm-box"), T0 = pose("mm-tbl"), n0 = myActs().length;
      await gizmoDrag("mm-box", NaN); await frames(2); await gizmoUp(); await frames(3); await caughtUp();
      const local = await localOf(["mm-box", "mm-tbl"]);
      check("MM25 a gizmo release the lead can't write (editOps refuses a non-number position) puts the lead and the table back, and writes nothing",
        on && near(local?.[0], B0) && near(local?.[1], T0) && myActs().length === n0, { on, local, B0, T0, acts: actsSince(n0) });
      await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3);
    }

    // the cap (edit/multimove.js MAX_GROUP = 16): 16 things arm and land as one act with every claim ended; 17 refuse to arm and
    // nothing moves, by a mesh drag or the gizmo, and the status bar says why
    const GN = Array.from({ length: 16 }, (_, i) => `mm-g${i}`); NAMES.push(...GN);
    let gok = true;
    for (const [i, n] of GN.entries()) gok = gok && await place(n, [sx - 9 + (i % 6) * 0.8, 0, sz + 3 + Math.floor(i / 6) * 0.8], [0.2, 0.2, 0.2]);
    check("MM (setup) 16 small crates in a grid", gok);
    await frame("mm-g0", 2);
    const atG = await evalJson(`__mmPress('mm-g0', null)`);
    check("MM (setup) a press point on the first crate", !!atG, { atG });
    if (gok && atG) {
      const P0 = Object.fromEntries([...GN, "mm-chair"].map((n) => [n, pose(n)]));
      // 17: the 16 crates and the chair
      await page(`(await import('/lib/edit/selection.js')).set(${JSON.stringify([...GN, "mm-chair"])}); return true;`);
      let n0 = myActs().length;
      // what the status bar showed, recorded as it changes: the 6 s hint is read from its own appearance, not from the bar after the
      // row's fixed waits (1.5 s for an arm that must not come, 1.5 s for a write that must not), which at a timeout scale of 2 or one
      // long frame gap outlast it (Winifred, #352 review of 400af0c51, 2)
      await page(`const b = document.getElementById('hintbar'); globalThis.__barSeen = []; globalThis.__barObs?.disconnect();
        globalThis.__barObs = new MutationObserver(() => __barSeen.push(b.textContent)); __barObs.observe(b, { subtree: true, childList: true, characterData: true }); return true;`);
      await gesture(atG, [atG[0] + 30, atG[1] + 10], undefined, { arms: false });
      await waitDisk(() => myActs().length > n0, 1500); await frames(3);
      const loc24 = await localOf([...GN, "mm-chair"]);
      const said = await evalJson(`(globalThis.__barObs.disconnect(), __barSeen.some((t) => t.includes('at most 16')))`);
      check("MM20 a mesh drag of one of 17 selected things refuses to arm: nothing moves, here or on the record, and the status bar says at most 16",
        myActs().length === n0 && [...GN, "mm-chair"].every((n, i) => near(loc24?.[i], P0[n]) && near(pose(n), P0[n])) && said, { acts: actsSince(n0), said, lead: [loc24?.[0], P0["mm-g0"]] });
      await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(${JSON.stringify([...GN, "mm-chair"])}); return true;`);
      const gz = await waitFor(`globalThis.__gizmo?.().attached === 'mm-g0'`);
      n0 = myActs().length;
      await evalJson(`(() => { const c = globalThis.__gizmo().controls; c.dispatchEvent({ type: 'dragging-changed', value: true });
        return import('/lib/world.js').then((m) => { m.entities.get('mm-g0').position.x += 1; c.dispatchEvent({ type: 'objectChange' }); c.dispatchEvent({ type: 'dragging-changed', value: false }); return true; }); })()`);
      await waitDisk(() => myActs().length > n0, 1500); await frames(3);
      const locG = await localOf(["mm-g0", "mm-g1"]);
      check("MM20 …and so does a gizmo drag of 17: nothing written, the lead and the rest where the log has them", gz && myActs().length === n0 && near(locG?.[0], P0["mm-g0"]) && near(locG?.[1], P0["mm-g1"]), { gz, acts: actsSince(n0), locG });
      await onRecord("mm-g0"); await frames(3);
      // 16: the crates alone
      await page(`(await import('/lib/edit/selection.js')).set(${JSON.stringify(GN)}); return true;`);
      n0 = myActs().length; const d0 = bobDrags.length;
      const drag = await gesture(atG, [atG[0] + 30, atG[1] + 10]);
      await waitDisk(() => myActs().length === n0 + 1, 4000); await caughtUp();
      const act = myActs().at(-1)?.e, reqs = act?.verb === "batch" ? act.body.args.requests : [];
      const ends = lastEnds(GN, d0), open = GN.filter((n) => !ends[n]);
      check("MM21 a mesh drag of 16 arms and lands as ONE act setting all 16 transforms", drag?.armed === true && myActs().length === n0 + 1 && reqs.length === 16 && GN.every((n) => !near(pose(n), P0[n])), { acts: actsSince(n0).length, reqs: reqs.length });
      check("MM21 …and the last sample bob saw of every one of the 16 ends its claim", open.length === 0, { open });
      if (myActs().length === n0 + 1) { await undo(); await waitDisk(() => near(pose("mm-g0"), P0["mm-g0"])); }
      await onRecord("mm-g0"); await frames(3);

      // a gizmo drag over the cap never moves anything, so it must hold nothing: an older drag's refusal (a lock question
      // cancelled while it is pressed) still puts the box it led back (#352 review, Fable)
      await frame("mm-tbl", 1.5);
      const atO = await evalJson(`__mmPress('mm-box', 'mm-tbl')`);
      const lk = atO && await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('set', { id: 'mm-tbl', component: 'lock', value: true })).ok;`);
      await waitFor(`import('/lib/net.js').then((m) => m.replica.st.entities['mm-tbl']?.c?.lock === true)`);
      await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
      const B0 = pose("mm-box"), T0 = pose("mm-tbl"); n0 = myActs().length;
      if (atO) await gesture(atO, [atO[0] + 30, atO[1] + 10]);
      const asked = await waitFor(`!!document.querySelector('#confirm-center [data-v="cancel"]')`, 6000);
      await page(`(await import('/lib/edit/selection.js')).set(${JSON.stringify(["mm-box", ...GN])}); return true;`);
      const on = await waitFor(`globalThis.__gizmo?.().attached === 'mm-box'`);
      const held = await localOf(["mm-box"]);
      // pressed, never moved (an objectChange would put the box back itself, as a cancelled drag does)
      await evalJson(`(globalThis.__gizmo().controls.dispatchEvent({ type: 'dragging-changed', value: true }), true)`); await frames(2);
      const sel17 = await evalJson(`import('/lib/edit/selection.js').then((m) => m.selection().ids.length)`);
      check("MM28 (setup) the table locked, the group release asks the lock question, the box left moved, and the gizmo pressed on the box with 17 selected",
        !!atO && lk && asked && on && sel17 === 17 && !near(held?.[0], B0), { asked, on, sel17, held, B0 });
      // the gesture's key hints outrank a flash on the status bar, so a drag that never starts must not claim them
      check("MM28 …and while it is held the status bar says why nothing moves (at most 16)", await waitFor(`document.body.innerText.includes('at most 16')`, 3000));
      // the handle moved while it never started: it holds nothing, so it must not put the box back either (an ungated pose-revert
      // each objectChange did), and the box stays where the older drag's question left it drawn, where the press found it
      await page(`if (!globalThis.__reverts) { globalThis.__reverts = []; (await import('/lib/base.js')).bus.on('pose-revert', (e) => __reverts.push(e.id)); } return true;`);
      const rvO = await evalJson(`__reverts.length`);
      await evalJson(`import('/lib/world.js').then((m) => { m.entities.get('mm-box').position.x += 1; globalThis.__gizmo().controls.dispatchEvent({ type: 'objectChange' }); return true; })`); await frames(2);
      const heldO = await localOf(["mm-box"]), rvs = await evalJson(`__reverts.slice(${rvO})`);
      check("MM47 an over-cap gizmo drag's handle moving puts nothing back and leaves the box where the press found it (the older drag's question still open)",
        !rvs.includes(NODE.get("mm-box")) && near(heldO?.[0], held?.[0]), { rvs, heldO, held });
      await cardArmed("MM28");
      await evalJson(`(document.querySelector('#confirm-center [data-v="cancel"]')?.click(), true)`);
      await frames(3); await caughtUp();
      const local = await localOf(["mm-box", "mm-tbl"]);
      // …and the handle moving again after that put-back holds the box where the put-back left it, not where the press found it
      await evalJson(`import('/lib/world.js').then((m) => { m.entities.get('mm-box').position.x += 1; globalThis.__gizmo().controls.dispatchEvent({ type: 'objectChange' }); return true; })`); await frames(2);
      const after = await localOf(["mm-box"]);
      check("MM47 …and after the older drag's put-back, the handle moving holds the box where the put-back left it", near(after?.[0], B0), { after, B0 });
      await gizmoUp(); await frames(3); await caughtUp();
      check("MM28 a lock question cancelled while an over-cap gizmo drag is pressed on the box puts the box back as well as the table, and nothing is written",
        myActs().length === n0 && near(local?.[0], B0) && near(local?.[1], T0) && near(pose("mm-box"), B0), { local, B0, T0, acts: actsSince(n0) });
      await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('delete', { id: 'mm-tbl', component: 'lock' })).ok;`);
      await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3);
    }

    // a follower whose object goes away mid-drag (someone else deletes it, or its object is retired) while it stays selected:
    // the release writes none of the group and puts the lead back, by the mesh drag and by the gizmo (bot #352 `1`)
    await frame("mm-tbl", 1.5);
    { const atV = await evalJson(`__mmPress('mm-box', 'mm-tbl')`);
      check("MM (setup) a press point on the box over the table, for the vanishing follower", !!atV, { atV });
      const vanish = () => page(`const w = await import('/lib/world.js'); globalThis.__mmGone = w.entities.get('mm-tbl'); w.entities.delete('mm-tbl'); return true;`);
      // the table's object comes back as it was taken, moved by the drag's preview (the release puts back only what it can reach); a
      // retired object comes back rebuilt from the fold in the product (realize/models.js), so the row puts it back from the log too
      const unvanish = () => page(`const w = await import('/lib/world.js'); if (globalThis.__mmGone) w.entities.set('mm-tbl', globalThis.__mmGone); delete globalThis.__mmGone;
        (await import('/lib/base.js')).bus.emit('pose-revert', { id: 'mm-tbl' }); return true;`);
      if (atV) {
        await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
        const B0 = pose("mm-box"), T0 = pose("mm-tbl"); let n0 = myActs().length;
        await gesture(atV, [atV[0] + 30, atV[1] + 10], vanish);
        await frames(3); await caughtUp();
        let local = await localOf(["mm-box"]); await unvanish();
        check("MM34 a mesh group drag whose follower's object went away mid-drag writes nothing and puts the lead back",
          myActs().length === n0 && near(local?.[0], B0) && near(pose("mm-box"), B0) && near(pose("mm-tbl"), T0), { local, B0, acts: actsSince(n0) });
        if (myActs().length > n0) { await undo(); await waitDisk(() => near(pose("mm-box"), B0)); }
        await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3);
        await page(`(await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
        const on = await waitFor(`globalThis.__gizmo?.().attached === 'mm-box'`);
        n0 = myActs().length;
        await gizmoDrag("mm-box", 1); await frames(2); await vanish(); await frames(2); await gizmoUp(); await frames(3); await caughtUp();
        local = await localOf(["mm-box"]); await unvanish();
        check("MM34 …and so does a gizmo group drag: nothing written, the lead back where the log has it",
          on && myActs().length === n0 && near(local?.[0], B0) && near(pose("mm-box"), B0), { on, local, B0, acts: actsSince(n0) });
        if (myActs().length > n0) { await undo(); await waitDisk(() => near(pose("mm-box"), B0)); }
        await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3);
        const vanishLead = () => page(`const w = await import('/lib/world.js'); globalThis.__mmGoneLead = w.entities.get('mm-box'); w.entities.delete('mm-box'); return true;`);
        const unvanishLead = () => page(`const w = await import('/lib/world.js'); if (globalThis.__mmGoneLead) w.entities.set('mm-box', globalThis.__mmGoneLead); delete globalThis.__mmGoneLead;
          const bus = (await import('/lib/base.js')).bus; bus.emit('pose-revert', { id: 'mm-box' }); bus.emit('pose-revert', { id: 'mm-tbl' }); return true;`);
        await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
        n0 = myActs().length; const dL = bobDrags.length;
        await gesture(atV, [atV[0] + 30, atV[1] + 10], vanishLead);
        await frames(3); await caughtUp();
        const tblL = (await localOf(["mm-tbl"]))?.[0], bobTbl = bobDrags.slice(dL).filter((m) => m.id === NODE.get("mm-tbl")).at(-1); await unvanishLead();
        check("MM34 …and a mesh group drag whose lead's object went away writes nothing and puts the follower back, here and for watchers",
          myActs().length === n0 && near(tblL, T0) && near(pose("mm-tbl"), T0) && near(bobTbl?.pos, T0), { tblL, T0, bobTbl, acts: actsSince(n0) });
        if (myActs().length > n0) { await undo(); await waitDisk(() => near(pose("mm-tbl"), T0)); }
        await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3);
        // the rows after these press the box over the table: the table must be drawn where the log has it, not where a drag left it
        const tblDrawn = (await localOf(["mm-tbl"]))?.[0];
        check("MM34 (cleanup) the table, taken away and put back, is drawn where the log has it", near(tblDrawn, pose("mm-tbl"), 0.005), { tblDrawn, onDisk: pose("mm-tbl") });
      }
    }

    // the inspector's own transform channels (panels.js ch:pos.*) preview on the thing themselves: a scrub there takes the thing
    // when it starts, so an older edit's refusal mid-scrub (a lock question cancelled) doesn't snap the preview back; and every
    // exit that writes nothing (Esc or back at the start: {live, end}; a release where it began) gives it back (#352 follow-up)
    const camPose = () => evalJson(`import('/lib/core.js').then((c) => [...c.camera.getWorldPosition(new c.THREE.Vector3()).toArray(), ...c.camera.getWorldQuaternion(new c.THREE.Quaternion()).toArray()].map((v) => +v.toFixed(3)))`);
    // the rows from here to MM42 press against this frame (frame('mm-tbl', 1.5) above); MM49f frames the table again after it takes
    // the camera out of build mode
    const cam48 = await camPose();
    { const lk = await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('set', { id: 'mm-box', component: 'lock', value: true })).ok;`);
      await waitFor(`import('/lib/net.js').then((m) => m.replica.st.entities['mm-box']?.c?.lock === true)`);
      await page(`if (!globalThis.__reverts) { globalThis.__reverts = []; (await import('/lib/base.js')).bus.on('pose-revert', (e) => __reverts.push(e.id)); } (await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box']); return true;`);
      const B0 = pose("mm-box"), n0 = myActs().length;
      // the older edit: a move of the box through the shared path, waiting on its lock question
      await page(`const W = await import('/lib/edit/writes.js'); const OP = await import('/shared/requests.js'); const t = (await import('/lib/net.js')).replica.st.entities['mm-box'].c.transform;
        globalThis.__olderMove = W.sendOps([OP.set('mm-box', 'transform', { ...t, pos: [t.pos[0] + 2, t.pos[1], t.pos[2]] })], { what: 'move the box' }); return true;`);
      const asked = await waitFor(`!!document.querySelector('#confirm-center [data-v="cancel"]')`, 6000);
      const X = (await localOf(["mm-box"]))?.[0]?.[0];
      const scrub = (x: number, o: any) => evalJson(`(globalThis.__editPanels().inspDo('ch:pos.x', ${x}, ${o ? JSON.stringify(o) : "undefined"}), true)`);
      await scrub(X + 0.5, { live: true }); await frames(2);
      const rv0 = await evalJson(`__reverts.length`);
      await cardArmed("MM48");
      await evalJson(`(document.querySelector('#confirm-center [data-v="cancel"]').click(), true)`); await evalJson(`globalThis.__olderMove.then(() => true)`); await frames(3);
      const midRv = await evalJson(`__reverts.slice(${rv0})`), mid = (await localOf(["mm-box"]))?.[0];
      check("MM48 (setup) the box locked, an older move of it waits on the lock question, and a channel scrub of translate x is in hand", lk && asked && Number.isFinite(X));
      check("MM48 the older move's cancel mid-scrub leaves the scrubbed box alone: no put-back, the preview where the scrub drew it",
        !midRv.includes(NODE.get("mm-box")) && Math.abs(mid?.[0] - (X + 0.5)) < 0.01, { midRv, mid, X });
      const rv1 = await evalJson(`__reverts.length`);
      await scrub(X, { live: true, end: true }); await frames(2);
      const endRv = await evalJson(`__reverts.slice(${rv1})`), atEnd = (await localOf(["mm-box"]))?.[0];
      check("MM48 …its exit that writes nothing ({live, end}: Esc, back at the start) puts the box back where the log has it",
        endRv.includes(NODE.get("mm-box")) && near(atEnd, B0), { endRv, atEnd, B0 });
      const rv2 = await evalJson(`__reverts.length`);
      await scrub(X + 0.5, { live: true }); await scrub(X); await frames(2);
      const noopRv = await evalJson(`__reverts.slice(${rv2})`);
      check("MM48 …and so does a release where the scrub began (the no-op commit), with nothing written",
        noopRv.includes(NODE.get("mm-box")) && myActs().length === n0 && near(pose("mm-box"), B0), { noopRv, acts: actsSince(n0) });
      // a run's release (fieldpanels commitRun → __run) ends the channel scrub too: one that writes nothing gives the box back,
      // and the next scrub takes the box afresh, not under the run's old hold (cold read, round 3)
      const rv3 = await evalJson(`__reverts.length`);
      await scrub(X + 0.5, { live: true });
      await evalJson(`(globalThis.__editPanels().inspDo('__run', {}), true)`); await frames(2);
      const runRv = await evalJson(`__reverts.slice(${rv3})`), afterRun = (await localOf(["mm-box"]))?.[0];
      check("MM49 a channel scrub whose run release writes nothing puts the box back where the log has it, as a lone channel's does",
        runRv.includes(NODE.get("mm-box")) && near(afterRun, B0) && myActs().length === n0, { runRv, afterRun, B0, acts: actsSince(n0) });
      // a run that WRITES (fieldpanels commits a run only when it moved: d.cur !== d.w0), refused (its lock question cancelled):
      // the next lone channel scrub starts from the log, not from the run's refused values, and holds the box anew, so its
      // no-write end still gives it back (cold read, round 4)
      const chan = (k: string, v: number, o: any) => evalJson(`(globalThis.__editPanels().inspDo('ch:pos.${k}', ${v}, ${o ? JSON.stringify(o) : "undefined"}), true)`);
      const [, Y, Z] = (await localOf(["mm-box"]))?.[0] ?? [];
      await scrub(X + 0.5, { live: true }); await chan("y", Y + 0.3, { live: true });
      await evalJson(`(globalThis.__editPanels().inspDo('__run', { 'ch:pos.x': ${X + 0.5}, 'ch:pos.y': ${Y + 0.3} }), true)`);
      const runAsked = await waitFor(`!!document.querySelector('#confirm-center [data-v="cancel"]')`, 6000);
      await cardArmed("MM49b");
      await evalJson(`(document.querySelector('#confirm-center [data-v="cancel"]').click(), true)`);
      await waitFor(`!document.querySelector('#confirm-center [data-v="cancel"]')`); await frames(3);
      const rv4 = await evalJson(`__reverts.length`);
      await chan("z", Z + 0.4, { live: true }); await frames(2);
      const zPrev = (await localOf(["mm-box"]))?.[0];
      check("MM49b after a run that wrote and was refused, the next lone channel scrub previews from the log (x, y where the log has them), not from the run's refused values",
        runAsked && near(zPrev, [B0[0], B0[1], Z + 0.4]) && myActs().length === n0, { runAsked, zPrev, B0, Z, acts: actsSince(n0) });
      await chan("z", Z, { live: true, end: true }); await frames(2);
      const zRv = await evalJson(`__reverts.slice(${rv4})`), zEnd = (await localOf(["mm-box"]))?.[0];
      check("MM49b …and it holds the box anew: its no-write end puts the box back where the log has it",
        zRv.includes(NODE.get("mm-box")) && near(zEnd, B0), { zRv, zEnd, B0 });
      await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('delete', { id: 'mm-box', component: 'lock' })).ok;`);
      await onRecord("mm-box"); await frames(3);
      // a run that wrote and was taken: the next scrub's `before` is the log after it, so a release back where that scrub began
      // writes nothing (from the run's stale start it would write a whole transform)
      const n1 = myActs().length;
      await scrub(X + 0.5, { live: true });
      await evalJson(`(globalThis.__editPanels().inspDo('__run', { 'ch:pos.x': ${X + 0.5} }), true)`);
      const ran = await waitDisk(() => Math.abs(pose("mm-box")?.[0] - (B0[0] + 0.5)) < 0.01); await onRecord("mm-box"); await frames(2);
      await chan("z", Z + 0.4, { live: true }); await chan("z", Z, {}); await frames(2);
      check("MM49c after a run that wrote, a lone channel scrub released where it began writes nothing (its before is the log after the run)",
        ran && myActs().length === n1 + 1, { ran, acts: actsSince(n1) });
      if (myActs().length > n1) { await undo(); await waitDisk(() => near(pose("mm-box"), B0)); }
      await onRecord("mm-box"); await frames(3);
      // another surface writes the box mid-scrub (a /mount from chat, the shared path): the scrub's hold is gone, so the next sample
      // opens a fresh one and its no-write end gives the box back (the class inspect.js's RV7 pins, on this file's lane)
      const rv5 = await evalJson(`__reverts.length`), n2 = myActs().length;
      await scrub(X + 0.5, { live: true });
      await page(`const W = await import('/lib/edit/writes.js'); const OP = await import('/shared/requests.js'); const t = (await import('/lib/net.js')).replica.st.entities['mm-box'].c.transform;
        return (await W.sendOps([OP.set('mm-box', 'transform', { ...t, pos: [t.pos[0], t.pos[1] + 0.2, t.pos[2]] })], { what: 'move the box' })).ok;`);
      const B1 = await waitDisk(() => Math.abs(pose("mm-box")?.[1] - (B0[1] + 0.2)) < 0.01) ? pose("mm-box") : null; await onRecord("mm-box"); await frames(2);
      await scrub(X + 0.7, { live: true }); await scrub(X, { live: true, end: true }); await frames(2);
      const wRv = await evalJson(`__reverts.slice(${rv5})`), wEnd = (await localOf(["mm-box"]))?.[0];
      check("MM49d a scrub whose box another edit of mine wrote mid-scrub: its no-write end still puts the box back where the log now has it",
        !!B1 && wRv.includes(NODE.get("mm-box")) && near(wEnd, B1), { B1, wRv, wEnd });
      if (myActs().length > n2) { await undo(); await waitDisk(() => near(pose("mm-box"), B0)); }
      await onRecord("mm-box"); await frames(3);
      // a run that mixes lanes: translate x previews here (panels.js ch:pos), scale x through inspect.js. Each lane's sample takes
      // the box from the other, so Esc (the peers restore {live}, then the leader says {live, end}) must end BOTH: whichever
      // sampled last holds the box, and it puts it back and closes the claim (cold read, round 5). Both leaders.
      const S0 = await evalJson(`import('/lib/world.js').then((m) => m.entities.get('mm-box').scale.x)`);
      for (const [lead, peer] of [["x", "sx"], ["sx", "x"]] as const) {
        const at = (k: string, d: number) => (k === "x" ? X + d : S0 + d / 2.5);
        const n3 = myActs().length, rv6 = await evalJson(`__reverts.length`);
        await chan(lead, at(lead, 0.5), { live: true }); await chan(peer, at(peer, 0.5), { live: true });
        await chan(lead, at(lead, 0.6), { live: true }); await chan(peer, at(peer, 0.6), { live: true });
        await chan(peer, at(peer, 0), { live: true }); await chan(lead, at(lead, 0), { live: true, end: true }); await frames(2);
        const mRv = await evalJson(`__reverts.slice(${rv6})`);
        check(`MM49e a mixed-lane run (leader ${lead}, peer ${peer}) Esc'd: the box is put back, nothing written`,
          mRv.includes(NODE.get("mm-box")) && myActs().length === n3, { mRv, acts: actsSince(n3) });
        if (myActs().length > n3) { await undo(); await waitDisk(() => near(pose("mm-box"), B0)); }
        await onRecord("mm-box"); await frames(2);
      }
      // leaving build mode mid-scrub ends both lanes' scrubs: the box goes back, no hold outlives the edit (cold read, round 5)
      for (const k of ["x", "sx"] as const) {
        const rv7 = await evalJson(`__reverts.length`);
        await chan(k, k === "x" ? X + 0.5 : S0 + 0.2, { live: true });
        await page(`const b = (await import('/lib/base.js')).bus; b.emit('build-mode', false); b.emit('build-mode', true); (await import('/lib/edit/selection.js')).set(['mm-box']); return true;`); await frames(2);
        const bRv = await evalJson(`__reverts.slice(${rv7})`);
        check(`MM49f leaving build mode mid-scrub (${k === "x" ? "translate x, this file's lane" : "scale x, inspect.js's"}) puts the box back`, bRv.includes(NODE.get("mm-box")), { bRv });
        await onRecord("mm-box"); await frames(2);
      }
      // leaving build mode puts the camera back on the avatar (controller.js: the edit pan zeroed, the distance and pitch clamped), and
      // the rows after these (MM30 to MM42) press the box over the table from the frame they were written against: frame it again.
      // Without this they passed here only where the avatar's view still showed the box over the table; on CI it didn't (#352 CI)
      await frame("mm-tbl", 1.5);
      const camBack = await camPose();
      check("MM49f …and the camera is framed on the table again, as the rows after it expect", near(camBack, cam48, 0.02), { cam48, camBack });
      // a run whose commit throws (a planner's bug: here a value whose toJSON throws, which editOps' not-a-number message reads) still ends both scrubs (cold read, round 5)
      { const rv8 = await evalJson(`__reverts.length`);
        await chan("x", X + 0.5, { live: true });
        const threw = await evalJson(`(() => { try { globalThis.__editPanels().inspDo('__run', { 'ch:pos.x': { toJSON() { throw new Error('boom'); } } }); return false; } catch { return true; } })()`); await frames(2);
        const tRv = await evalJson(`__reverts.slice(${rv8})`);
        check("MM49g a run release whose commit throws still ends the scrub: the box goes back", threw && tRv.includes(NODE.get("mm-box")), { threw, tRv });
        await onRecord("mm-box"); await frames(2); }
      // a scrub handle takes a sideways touch drag (not the browser's pan); an up/down drag still scrolls the panel. A style check
      // only: no touch device runs this probe (cold read, round 5)
      const ta = await evalJson(`(() => { const r = [...document.querySelectorAll('.sp-num, .sp-label.sp-chan')]; return { n: r.length, all: r.every((e) => getComputedStyle(e).touchAction === 'pan-y pinch-zoom') }; })()`);
      check("MM49h the scrub handles (number boxes, channel names) say touch-action: pan-y pinch-zoom (the panel scrolls and the page still pinch-zooms; bot review of f60a13524, `5`)", ta.n > 0 && ta.all, ta);
    }

    // a lock question still open when a pivot-tool drag of its lead begins: the pivot drag moves only the pivot and writes no
    // transform, so it must hold nothing; cancelling the question puts the box back too (bot #352 `2`). Its release still writes
    // the pivot it was given, measured against the box as it stood at the press, not the box put back under it: first a control,
    // the same untouched pivot drag with no question open, says what that pivot is
    const pivotOn = () => disk().entities[NODE.get("mm-box")]?.c.pivot?.pos ?? null;
    const pivotDrag = async () => { await page(`(await import('/lib/edit/selection.js')).set(['mm-box']); (await import('/lib/edit/build.js')).setTool('pivot'); return true;`);
      const on = await waitFor(`globalThis.__gizmo?.().attached === 'mm-box' && globalThis.__gizmo?.().viaProxy === true`);
      await evalJson(`(globalThis.__gizmo().controls.dispatchEvent({ type: 'dragging-changed', value: true }), true)`); await frames(2); return on; };
    const unpivot = async () => { await page(`const m = await import('/lib/net.js'); if (m.replica.st.entities['mm-box']?.c?.pivot) await m.sendRequest('delete', { id: 'mm-box', component: 'pivot' }); return true;`);
      await waitFor(`import('/lib/net.js').then((m) => !m.replica.st.entities['mm-box']?.c?.pivot)`); };
    let P_ctrl: any = null;
    { const on = await pivotDrag(); await gizmoUp(); await frames(3); await caughtUp(); P_ctrl = pivotOn();
      check("MM30 (setup) a control: an untouched pivot-tool drag of the box, with no question open, writes its pivot", on, { on, pivot: P_ctrl });
      await page(`(await import('/lib/edit/build.js')).setTool('move'); return true;`); await unpivot(); await onRecord("mm-box"); await frames(3); }
    { const atP = await evalJson(`__mmPress('mm-box', 'mm-tbl')`);
      const lk = atP && await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('set', { id: 'mm-tbl', component: 'lock', value: true })).ok;`);
      await waitFor(`import('/lib/net.js').then((m) => m.replica.st.entities['mm-tbl']?.c?.lock === true)`);
      await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
      const B0 = pose("mm-box"), T0 = pose("mm-tbl");
      if (atP) await gesture(atP, [atP[0] + 30, atP[1] + 10]);
      const asked = await waitFor(`!!document.querySelector('#confirm-center [data-v="cancel"]')`, 6000);
      const held = await localOf(["mm-box"]);
      const on = await pivotDrag();
      check("MM30 (setup) the table locked, the group release asks the lock question, the box left moved, and a pivot-tool gizmo drag pressed on the box",
        !!atP && lk && asked && on && !near(held?.[0], B0), { asked, on, held, B0 });
      await cardArmed("MM30");
      await evalJson(`(document.querySelector('#confirm-center [data-v="cancel"]')?.click(), true)`);
      await frames(3); await caughtUp();
      await gizmoUp(); await frames(3); await caughtUp();
      const local = await localOf(["mm-box", "mm-tbl"]);
      check("MM30 a lock question cancelled during a pivot-tool drag of the box puts the box back as well as the table (the pivot drag holds nothing)",
        near(local?.[0], B0) && near(local?.[1], T0) && near(pose("mm-box"), B0) && near(pose("mm-tbl"), T0), { local, B0, T0, disk: [pose("mm-box"), pose("mm-tbl")] });
      // the pivot it wrote: the record's, and the replica's once it has it, before anything is cleaned up
      const P1 = pivotOn(), sameP = (a: any, b: any) => JSON.stringify(a) === JSON.stringify(b) || near(a, b, 0.005);
      const rep1 = await tryUntil("the replica has the box's pivot", () => evalJson(`import('/lib/net.js').then((m) => JSON.stringify(m.replica.st.entities['mm-box']?.c?.pivot?.pos ?? null))`).then((j) => (j === JSON.stringify(P1) ? j : null)), { ms: 4000 });
      check("MM30 …and its release writes the pivot an untouched pivot drag writes (measured against the box as it was at the press), not one off by the put-back",
        sameP(P1, P_ctrl) && !!rep1, { pivot: P1, control: P_ctrl, replica: rep1 ?? null });
      await page(`(await import('/lib/edit/build.js')).setTool('move'); const m = await import('/lib/net.js'); await m.sendRequest('delete', { id: 'mm-tbl', component: 'lock' }); return true;`);
      await unpivot();
      await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3); await settle();
    }

    // a tool key during a gizmo drag takes effect when it ends: the release re-seats the controls at once, so a press on the
    // still-visible handle right after it (before the four-frame sync) is a pivot drag on the proxy seated at the box, never
    // one on the box itself measuring a proxy left on another thing (bot #352 `41`; the cold read's repro). The pivot it
    // writes is the control's (MM30)
    { await page(`(await import('/lib/edit/selection.js')).set(['mm-tbl']); (await import('/lib/edit/build.js')).setTool('pivot'); return true;`);
      const onT = await waitFor(`globalThis.__gizmo?.().attached === 'mm-tbl' && globalThis.__gizmo?.().viaProxy === true`);
      await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box']); return true;`);
      const onB = await waitFor(`globalThis.__gizmo?.().attached === 'mm-box' && globalThis.__gizmo?.().viaProxy === false`);
      const seat = await evalJson(`Promise.all([import('/lib/world.js')]).then(([w]) => ({ proxy: globalThis.__gizmo().proxyPos, tbl: w.entities.get('mm-tbl').position.toArray(), box: w.entities.get('mm-box').position.toArray() }))`);
      check("MM39 (setup) the proxy left seated on the table by the pivot tool, then the move gizmo on the box", onT && onB && near(seat?.proxy, seat?.tbl, 0.05) && !near(seat?.proxy, seat?.box, 0.05), seat);
      // in one turn, no frame between: a move drag begins, P is pressed, it ends; the handle is pressed again and let go
      const vp = await page(`const b = await import('/lib/edit/build.js'); const c = globalThis.__gizmo().controls;
        c.dispatchEvent({ type: 'dragging-changed', value: true }); b.setTool('pivot'); c.dispatchEvent({ type: 'dragging-changed', value: false });
        c.dispatchEvent({ type: 'dragging-changed', value: true }); const vp = globalThis.__gizmo().viaProxy; c.dispatchEvent({ type: 'dragging-changed', value: false }); return vp;`);
      await frames(3); await caughtUp();
      const P1 = pivotOn(), same = JSON.stringify(P1) === JSON.stringify(P_ctrl) || near(P1, P_ctrl, 0.005);
      check("MM39 a press right after a gizmo drag that P was pressed during is a pivot drag on the proxy at the box, and writes the box's own pivot (the control's), not the table's place",
        vp === true && same, { vp, pivot: P1, control: P_ctrl });
      await page(`(await import('/lib/edit/build.js')).setTool('move'); return true;`); await unpivot();
      await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3);
    }

    // a gizmo group drag whose handle is held still keeps its claims: TransformControls sends objectChange only when the pointer
    // moves, so the drag relays every frame on its own; bob keeps getting samples of the lead and the follower (bot #352 `3`)
    { await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
      const on = await waitFor(`globalThis.__gizmo?.().attached === 'mm-box'`);
      const B0 = pose("mm-box"), n0 = myActs().length;
      await gizmoDrag("mm-box", 0.5); await frames(2); await caughtUp();
      const d1 = bobDrags.length; await pause("the handle held still past CLAIM_MS: the elapsed time is what MM31 tests", 1800); await caughtUp();
      const live = Object.fromEntries(["mm-box", "mm-tbl"].map((n) => [n, bobDrags.slice(d1).filter((m) => m.id === NODE.get(n) && m.end !== true).length]));
      check("MM31 a gizmo group drag held still past CLAIM_MS (1.5 s) keeps relaying: bob gets fresh samples of the box and of the table while it is held",
        on && live["mm-box"] > 0 && live["mm-tbl"] > 0, { on, live });
      await gizmoUp(); await waitDisk(() => myActs().length === n0 + 1, 4000); await caughtUp();
      if (myActs().length === n0 + 1) { await undo(); await waitDisk(() => near(pose("mm-box"), B0)); }
      await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3);
    }

    // a selection change between the press and the travel (a placement's reply selecting what it made, the Hierarchy) drops the
    // press: the drag never arms on the newly selected thing with the pressed one's start and expect (bot #352 `4`). An armed
    // drag whose lead left the selection is cancelled on the next frame (followSelection), so the travel and the release come
    // in one turn, no frame between: the window a quick flick-and-release leaves
    { await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box']); return true;`);
      const atS = await evalJson(`__mmPress('mm-box', null)`);
      const B0 = pose("mm-box"), H0 = pose("mm-chair"), n0 = myActs().length, r0 = await evalJson(`__refused.length`);
      let armed = null;
      if (atS) {
        await evalJson(`import('/lib/core.js').then((m) => (m.canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: ${atS[0]}, clientY: ${atS[1]} })), true))`);
        await frames(2); await page(`(await import('/lib/edit/selection.js')).set(['mm-chair']); return true;`); await frames(2);
        armed = await evalJson(`(() => { dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: ${atS[0] + 30}, clientY: ${atS[1] + 10} })); const a = globalThis.__buildDrag?.()?.armed === true;
          dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: ${atS[0] + 30}, clientY: ${atS[1] + 10} })); return a; })()`);
      }
      await frames(3); await caughtUp();
      const local = await localOf(["mm-box", "mm-chair"]), refused = await evalJson(`__refused.slice(${r0}).map((r) => r.refused?.code ?? r.text)`);
      check("MM32 a selection change between the press and the travel (the chair selected elsewhere) drops the press: it never arms, nothing moves, nothing is sent (no act, no refusal)",
        !!atS && armed === false && myActs().length === n0 && refused?.length === 0 && near(local?.[0], B0) && near(local?.[1], H0) && near(pose("mm-chair"), H0), { atS, armed, refused, local, B0, H0, acts: actsSince(n0) });
      if (myActs().length > n0) { await undo(); await waitDisk(() => near(pose("mm-chair"), H0)); }
      await onRecord("mm-chair"); await onRecord("mm-box"); await frames(3);
    }

    // …and so does one that keeps the pressed thing but drops a follower the press picked (the table, deselected in the
    // Hierarchy): the arm checks the whole selection, as followSelection does for an armed drag (bot #352 `4`, cold read)
    { await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
      const atF = await evalJson(`__mmPress('mm-box', 'mm-tbl')`);
      const B0 = pose("mm-box"), T0 = pose("mm-tbl"), n0 = myActs().length, r0 = await evalJson(`__refused.length`), d0 = bobDrags.length;
      let armed = null, picked = null;
      if (atF) {
        await evalJson(`import('/lib/core.js').then((m) => (m.canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: ${atF[0]}, clientY: ${atF[1]} })), true))`);
        await frames(2); picked = await evalJson(`globalThis.__buildDrag?.()?.follow ?? null`);
        await page(`(await import('/lib/edit/selection.js')).set(['mm-box']); return true;`); await frames(2);
        armed = await evalJson(`(() => { dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: ${atF[0] + 30}, clientY: ${atF[1] + 10} })); const a = globalThis.__buildDrag?.()?.armed === true;
          dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: ${atF[0] + 30}, clientY: ${atF[1] + 10} })); return a; })()`);
      }
      await frames(3); await caughtUp();
      const local = await localOf(["mm-box", "mm-tbl"]), refused = await evalJson(`__refused.slice(${r0}).map((r) => r.refused?.code ?? r.text)`);
      const sent = bobDrags.slice(d0).filter((m) => m.id === NODE.get("mm-tbl") || m.id === NODE.get("mm-box")).length;
      check("MM36 a follower the press picked, dropped from the selection before the travel, drops the press: it never arms, nothing moves, nothing is sent",
        !!atF && picked?.includes(NODE.get("mm-tbl")) && armed === false && myActs().length === n0 && refused?.length === 0 && sent === 0 && near(local?.[0], B0) && near(local?.[1], T0),
        { atF, picked, armed, refused, sent, local, B0, T0, acts: actsSince(n0) });
      if (myActs().length > n0) { await undo(); await waitDisk(() => near(pose("mm-box"), B0) && near(pose("mm-tbl"), T0)); }
      await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3);
    }

    // …and a Shift-press on a selected thing that isn't the primary (it would lead the group, re-selected at the arm), once the
    // selection has changed meanwhile: the press is dropped, and the changed selection stays (bot #352 `4`, cold read)
    { await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
      const atT = await evalJson(`__mmPress('mm-tbl', null)`);
      const B0 = pose("mm-box"), T0 = pose("mm-tbl"), H0 = pose("mm-chair"), n0 = myActs().length;
      let drag = null;
      if (atT) drag = await gesture(atT, [atT[0], atT[1] - 30], undefined, { shift: true, arms: false, preArm: () => page(`(await import('/lib/edit/selection.js')).set(['mm-chair']); return true;`) });
      await frames(3); await caughtUp();
      const local = await localOf(["mm-box", "mm-tbl", "mm-chair"]), sel = await evalJson(`import('/lib/edit/selection.js').then((m) => m.selection().ids)`);
      check("MM40 a Shift-press on the table (selected, not the primary), then a selection change before the travel, drops the press: nothing moves or is written, and the chair stays selected",
        !!atT && drag === null && myActs().length === n0 && near(local?.[0], B0) && near(local?.[1], T0) && near(local?.[2], H0) && JSON.stringify(sel) === JSON.stringify([NODE.get("mm-chair")]),
        { atT, drag, sel, local, B0, T0, acts: actsSince(n0) });
      if (myActs().length > n0) { await undo(); await waitDisk(() => near(pose("mm-box"), B0) && near(pose("mm-tbl"), T0)); }
      await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3);
    }

    // the same Shift-press on the table with the selection unchanged is a vertical drag of the lot, led by it: one act raising
    // both by the same height, and the table first in the selection (MM10, MM11 and MM14 press the primary; this one doesn't)
    // (bot #352 `4`, cold read)
    { await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
      const atT = await evalJson(`__mmPress('mm-tbl', null)`);
      const B0 = pose("mm-box"), T0 = pose("mm-tbl"), n0 = myActs().length;
      let drag = null;
      if (atT) drag = await gesture(atT, [atT[0], atT[1] - 30], undefined, { shift: true });
      await waitDisk(() => myActs().length === n0 + 1, 4000); await waitDisk(() => !near(pose("mm-tbl"), T0), 3000);
      const B1 = pose("mm-box"), T1 = pose("mm-tbl"), sel = await evalJson(`import('/lib/edit/selection.js').then((m) => m.selection().ids)`);
      const dy = T1 && B1 ? [T1[1] - T0[1], B1[1] - B0[1]] : null;
      check("MM41 a Shift-press on the table (selected, not the primary) with the selection unchanged drags the lot up: one act, both risen by the same height, the table now leading the selection",
        !!atT && drag?.armed === true && myActs().length === n0 + 1 && !!dy && dy[0] > 0.005 && Math.abs(dy[0] - dy[1]) < 0.01 && Math.abs(T1[0] - T0[0]) < 0.01 && Math.abs(T1[2] - T0[2]) < 0.01
          && JSON.stringify(sel) === JSON.stringify([NODE.get("mm-tbl"), NODE.get("mm-box")]), { atT, drag, dy, T0, T1, B0, B1, sel, acts: actsSince(n0) });
      if (myActs().length === n0 + 1) { await undo(); await waitDisk(() => near(pose("mm-box"), B0) && near(pose("mm-tbl"), T0)); }
      await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3);
    }

    // …and with a thing ADDED to the selection meanwhile (the chair, Ctrl-clicked in): the selection is no longer the group the
    // press picked, so the press is dropped, nothing moves, and the chair stays selected (re-selecting the group would drop it)
    { await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
      const atT = await evalJson(`__mmPress('mm-tbl', null)`);
      const B0 = pose("mm-box"), T0 = pose("mm-tbl"), H0 = pose("mm-chair"), n0 = myActs().length;
      let drag = null;
      if (atT) drag = await gesture(atT, [atT[0], atT[1] - 30], undefined, { shift: true, arms: false, preArm: () => page(`(await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl', 'mm-chair']); return true;`) });
      await frames(3); await caughtUp();
      const local = await localOf(["mm-box", "mm-tbl", "mm-chair"]), sel = await evalJson(`import('/lib/edit/selection.js').then((m) => m.selection().ids)`);
      check("MM42 a Shift-press on the table, then the chair added to the selection before the travel, drops the press: nothing moves or is written, and the chair stays selected",
        !!atT && drag === null && myActs().length === n0 && near(local?.[0], B0) && near(local?.[1], T0) && near(local?.[2], H0)
          && JSON.stringify(sel) === JSON.stringify(["mm-box", "mm-tbl", "mm-chair"].map((n) => NODE.get(n))), { atT, drag, sel, local, acts: actsSince(n0) });
      if (myActs().length > n0) { await undo(); await waitDisk(() => near(pose("mm-box"), B0) && near(pose("mm-tbl"), T0)); }
      await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3);
    }

    // a planar group drag whose ray runs out toward the horizon meets the plane hundreds of metres out: the lot goes no further
    // than the drag's reach (20 m, aimPoint's placeable range) from where the lead started (bot #352 `7`)
    await page(`const { THREE } = await import('/lib/core.js'); const w = await import('/lib/world.js'); const C = await import('/lib/player/controller.js');
      const b = new THREE.Box3().setFromObject(w.entities.get('mm-box')); C.setCamPitch(0.12); return C.frameOn(b.getCenter(new THREE.Vector3()), 3);`);
    await frames(2); await settle();
    { await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-box', 'mm-tbl']); return true;`);
      const atR = await evalJson(`__mmPress('mm-box', null)`);
      const far = atR && await evalJson(`Promise.all([import('/lib/core.js'), import('/lib/world.js')]).then(([c, w]) => { const T = c.THREE, B = w.entities.get('mm-box').getWorldPosition(new T.Vector3());
        const pl = new T.Plane(new T.Vector3(0, 1, 0), -B.y), rc = new T.Raycaster(), h = new T.Vector3();
        for (let y = ${atR?.[1]}; y > 4; y--) { rc.setFromCamera(new T.Vector2(${atR?.[0]} / innerWidth * 2 - 1, -(y / innerHeight) * 2 + 1), c.camera);
          if (rc.ray.intersectPlane(pl, h) && Math.hypot(h.x - B.x, h.z - B.z) > 150) return [${atR?.[0]}, y]; }
        return null; })`);
      check("MM (setup) a press point on the box, and a point above it whose ray meets the box's plane over 150 m out", !!atR && !!far, { atR, far });
      if (atR && far) {
        const B0 = pose("mm-box"), T0 = pose("mm-tbl"), n0 = myActs().length;
        await gesture(atR, far);
        await waitDisk(() => myActs().length === n0 + 1, 4000); await waitDisk(() => !near(pose("mm-box"), B0), 3000);
        const B1 = pose("mm-box"), T1 = pose("mm-tbl"), d = B1 ? Math.hypot(B1[0] - B0[0], B1[2] - B0[2]) : null;
        check("MM33 a planar group drag run out toward the horizon carries the lot at most 20 m (one act, both level, the same move), not hundreds of metres",
          myActs().length === n0 + 1 && d != null && d > 5 && d <= 20.01 && Math.abs(B1[1] - B0[1]) < 0.01 && sameMove(B0, B1, T0, T1), { d, B0, B1, T0, T1, acts: actsSince(n0) });
        if (myActs().length === n0 + 1) { await undo(); await waitDisk(() => near(pose("mm-box"), B0) && near(pose("mm-tbl"), T0)); }
        await onRecord("mm-box"); await onRecord("mm-tbl"); await frames(3);
      }
    }

    // a press whose ray points above the lead's plane (looking up at a tall pole): the group takes hold the first frame a ray
    // meets the plane within reach (20 m of where the lead started), from where the lead stands then, so taking hold moves
    // nothing; from there the lead moves by exactly what the hit does (bot #352 `6`; the row reverted with the late grab in
    // a913e4e8a, back with the reach limit). Points down one screen column, each ray dipping more: F meets the plane 25–60 m
    // out (beyond reach), N is the first within 15 m, M between N and the bottom, B at the bottom
    NAMES.push("mm-pole", "mm-stool");
    const poleOk = await place("mm-pole", [sx - 4, 0, sz - 4.5], [0.3, 3, 0.3]) && await place("mm-stool", [sx - 5.5, 0, sz - 4.5], [0.3, 0.3, 0.3]);
    check("MM (setup) a tall pole and a stool", poleOk);
    await page(`const { THREE } = await import('/lib/core.js'); const w = await import('/lib/world.js'); const C = await import('/lib/player/controller.js');
      const b = new THREE.Box3().setFromObject(w.entities.get('mm-pole')); C.setCamPitch(-0.3); return C.frameOn(b.getCenter(new THREE.Vector3()), 2);`);
    await frames(2); await settle();
    const up = await evalJson(`Promise.all([import('/lib/core.js'), import('/lib/world.js')]).then(([c, w]) => { const T = c.THREE, P = w.entities.get('mm-pole');
      const O = P.getWorldPosition(new T.Vector3()), cy = c.camera.getWorldPosition(new T.Vector3()).y, pl = new T.Plane(new T.Vector3(0, 1, 0), -O.y);
      const ray = (x, y) => { const rc = new T.Raycaster(); rc.setFromCamera(new T.Vector2(x / innerWidth * 2 - 1, -(y / innerHeight) * 2 + 1), c.camera); return rc.ray; };
      const hit = (x, y) => { const h = new T.Vector3(); return ray(x, y).intersectPlane(pl, h) ? [h.x, h.z] : null; };
      const dist = (x, y) => { const h = hit(x, y); return h ? Math.hypot(h[0] - O.x, h[1] - O.z) : Infinity; };
      const b = new T.Box3().setFromObject(P), mid = new T.Vector3((b.min.x + b.max.x) / 2, b.max.y, (b.min.z + b.max.z) / 2).project(c.camera);
      const px = Math.round((mid.x + 1) / 2 * innerWidth); let py = 10;   // on screen: a press a person could make
      while (py < innerHeight - 10 && !(__mmHit(px, py, 'mm-pole', null).onLead && ray(px, py).direction.y > 0.05)) py += 4;
      const at = py < innerHeight - 10 ? [px, py] : null;
      let f = py; while (f < innerHeight - 4 && !(dist(px, f) > 25 && dist(px, f) < 60)) f += 1;
      let n = f; while (n < innerHeight - 4 && !(dist(px, n) <= 15)) n += 1;
      const B = innerHeight - 4, m = Math.round((n + B) / 2), pt = (y, dx) => ({ px: [px + dx, y], hit: hit(px + dx, y), dist: dist(px + dx, y) });
      return { at, F: f < innerHeight - 4 ? pt(f, 0) : null, N: pt(n, 10), M: pt(m, 20), B: B - n >= 40 ? pt(B, 30) : null, camAbove: cy > O.y + 0.05, cy, oy: O.y }; })`);
    const pts = !!up?.at && !!up?.F && up.F.dist > 25 && up.F.dist < 60 && up.N?.dist <= 20 && !!up?.B && up?.camAbove;
    check("MM (setup) a press point on the pole whose ray points up from above its origin, a point whose ray meets the plane 25–60 m out, and three within reach", pts, up);
    const mv = async (p: number[]) => { await evalJson(`(dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: ${p[0]}, clientY: ${p[1]} })), true)`); await frames(3); };
    const plus = (L: number[], a: number[], b: number[]) => [L[0] + b[0] - a[0], L[1], L[2] + b[1] - a[1]];   // L moved by the hit's move a → b
    // press, arm, then the given points in order, reading the lead after each; release on the last; returns the lead after each
    const poleDrag = async (route: any[]) => {
      await evalJson(`import('/lib/core.js').then((m) => (m.canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: ${up.at[0]}, clientY: ${up.at[1]} })), true))`);
      await mv([up.at[0] + 6, up.at[1]]); const armed = await waitFor(`globalThis.__buildDrag?.()?.armed === true`);
      const seen: any[] = []; for (const q of route) { await mv(q.px); seen.push((await localOf(["mm-pole"]))?.[0]); }
      const last = route.at(-1).px; await evalJson(`(dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: ${last[0]}, clientY: ${last[1]} })), true)`);
      return { armed, seen }; };
    if (poleOk && pts) {
      await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-pole', 'mm-stool']); return true;`);
      const L0 = pose("mm-pole"), F0 = pose("mm-stool"); let n0 = myActs().length;
      // MM12: N, M, B. It takes hold at N (the lead stays at L0), then moves by the hit's move from N
      let r = await poleDrag([up.N, up.M, up.B]);
      await waitDisk(() => myActs().length === n0 + 1, 4000); await waitDisk(() => JSON.stringify(pose("mm-stool")) !== JSON.stringify(F0), 3000);
      let L1 = pose("mm-pole"), F1 = pose("mm-stool");
      check("MM12 a group drag pressed with the ray above the lead's plane takes hold where a ray first meets it within reach, moving nothing there (the lead still at its start)",
        r.armed && near(r.seen[0], L0, 0.1), { seen: r.seen, L0, N: up.N });
      check("MM12 …then the lead moves by exactly the hit's move from the take-hold, and the release writes that: one act, both level, the same move",
        near(r.seen[1], plus(L0, up.N.hit, up.M.hit), 0.1) && myActs().length === n0 + 1 && !!L1 && near(L1, plus(L0, up.N.hit, up.B.hit), 0.1) && Math.abs(F1[1] - F0[1]) < 0.01 && sameMove(F0, F1, L0, L1),
        { seen: r.seen, wantM: plus(L0, up.N.hit, up.M.hit), L1, wantB: plus(L0, up.N.hit, up.B.hit), F0, F1, acts: actsSince(n0) });
      if (myActs().length === n0 + 1) { await undo(); await waitDisk(() => near(pose("mm-pole"), L0) && near(pose("mm-stool"), F0)); }
      await onRecord("mm-pole"); await onRecord("mm-stool"); await frames(3);
      // MM35: F first (its ray meets the plane beyond reach: no take-hold there), then N, then B
      n0 = myActs().length;
      r = await poleDrag([up.F, up.N, up.B]);
      await waitDisk(() => myActs().length === n0 + 1, 4000); await waitDisk(() => JSON.stringify(pose("mm-stool")) !== JSON.stringify(F0), 3000);
      L1 = pose("mm-pole"); F1 = pose("mm-stool");
      check("MM35 a ray that first meets the plane beyond reach (25–60 m) takes no hold there: the lead is still at its start after F, and after N, where it does take hold",
        r.armed && near(r.seen[0], L0, 0.1) && near(r.seen[1], L0, 0.1), { seen: r.seen, L0, F: up.F, N: up.N });
      check("MM35 …and the release writes the move from N's hit to B's: one act, both level, the same move",
        myActs().length === n0 + 1 && !!L1 && near(L1, plus(L0, up.N.hit, up.B.hit), 0.1) && sameMove(F0, F1, L0, L1), { L1, want: plus(L0, up.N.hit, up.B.hit), acts: actsSince(n0) });
      if (myActs().length === n0 + 1) { await undo(); await waitDisk(() => near(pose("mm-pole"), L0) && near(pose("mm-stool"), F0)); }
      await onRecord("mm-pole"); await onRecord("mm-stool"); await frames(3);
    }

    // a press on the pole whose ray dips just below level meets the pole's plane far beyond reach (40–400 m): the press, too,
    // takes hold only within 20 m of where its ray met the thing, so a small travel can't throw the group (cold read of
    // f43cf6787; the reviewer's row, Esc sent as the key handler reads it)
    if (poleOk && pts) {
      const tall = await evalJson(`Promise.all([import('/lib/core.js'), import('/lib/world.js')]).then(([c, w]) => { const T = c.THREE, P = w.entities.get('mm-pole');
        const O = P.getWorldPosition(new T.Vector3()), pl = new T.Plane(new T.Vector3(0, 1, 0), -O.y);
        const ray = (x, y) => { const rc = new T.Raycaster(); rc.setFromCamera(new T.Vector2(x / innerWidth * 2 - 1, -(y / innerHeight) * 2 + 1), c.camera); return rc.ray; };
        const dist = (x, y) => { const h = new T.Vector3(); return ray(x, y).intersectPlane(pl, h) ? Math.hypot(h.x - O.x, h.z - O.z) : Infinity; };
        const px = ${up.at[0]}; for (let y = 10; y < innerHeight - 10; y += 1) { const d = dist(px, y); if (d > 40 && d < 400 && __mmHit(px, y, 'mm-pole', null).onLead) return { at: [px, y], dist: d, dist2: dist(px, y + 16) }; }
        return null; })`);
      check("MM (setup) a press point on the pole whose ray meets its plane 40–400 m out", !!tall, tall);
      if (tall) {
        await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-pole', 'mm-stool']); return true;`);
        const L0 = pose("mm-pole"), n0 = myActs().length;
        await evalJson(`import('/lib/core.js').then((m) => (m.canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: ${tall.at[0]}, clientY: ${tall.at[1]} })), true))`);
        await mv([tall.at[0], tall.at[1] + 6]); const armed = await waitFor(`globalThis.__buildDrag?.()?.armed === true`);
        await mv([tall.at[0], tall.at[1] + 16]); const seen = (await localOf(["mm-pole"]))?.[0];
        await key("Escape"); await frames(2);
        const cancelled = await evalJson(`globalThis.__buildDrag?.() === null`);
        await evalJson(`(dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: ${tall.at[0]}, clientY: ${tall.at[1] + 16} })), true)`); await frames(3); await caughtUp();
        const moved = seen ? Math.hypot(seen[0] - L0[0], seen[2] - L0[2]) : null, back = (await localOf(["mm-pole"]))?.[0];
        check("MM38 a 16 px travel from a grazing press on the pole (its ray meeting the plane far beyond reach) moves the lead less than 1 m; Esc then ends it with nothing written",
          armed && moved != null && moved < 1 && cancelled && myActs().length === n0 && near(back, L0), { tall, armed, seen, L0, moved, cancelled, back, acts: actsSince(n0) });
        if (myActs().length > n0) { await undo(); await waitDisk(() => near(pose("mm-pole"), L0)); }
        await onRecord("mm-pole"); await onRecord("mm-stool"); await frames(3);
      }
    }

    // a press on a large thing's far end, more than 20 m from its origin: the press ray met the thing, so the group drag takes
    // hold at the press (the press measures its reach from where its ray met the thing, so a far end is near; MM38 is the grazing ray it refuses) (cold read of #352 `6`)
    NAMES.push("mm-long");
    const longOk = await place("mm-long", [sx - 4, 0, sz + 20], [20, 0.3, 0.3]);
    await page(`const { THREE } = await import('/lib/core.js'); const w = await import('/lib/world.js'); const C = await import('/lib/player/controller.js');
      const L = w.entities.get('mm-long'), O = L.getWorldPosition(new THREE.Vector3()), b = new THREE.Box3().setFromObject(L);
      C.setCamPitch(0.7); return C.frameOn(new THREE.Vector3(Math.min(b.max.x - 1, O.x + 24), b.max.y, (b.min.z + b.max.z) / 2), 2);`);
    await frames(2); await settle();
    // any pixel on it whose ray meets its plane more than 20 m from its origin (the screen scanned, so the framing needn't be exact)
    const far = await evalJson(`Promise.all([import('/lib/core.js'), import('/lib/world.js')]).then(([c, w]) => { const T = c.THREE, L = w.entities.get('mm-long');
      const O = L.getWorldPosition(new T.Vector3()), b = new T.Box3().setFromObject(L), pl = new T.Plane(new T.Vector3(0, 1, 0), -O.y), rc = new T.Raycaster(), h = new T.Vector3();
      let best = null;
      for (let y = 20; y < innerHeight - 20; y += 8) for (let x = 20; x < innerWidth - 20; x += 8) {
        rc.setFromCamera(new T.Vector2(x / innerWidth * 2 - 1, -(y / innerHeight) * 2 + 1), c.camera);
        if (!rc.intersectObject(L, true).length || !rc.ray.intersectPlane(pl, h)) continue;
        const d = Math.hypot(h.x - O.x, h.z - O.z); if (d > 24 && d < 32 && (!best || d < best.dist) && __mmHit(x, y, 'mm-long', null).onLead) best = { at: [x, y], dist: d };
      }
      return best ? { ...best, len: b.max.x - b.min.x } : { diag: true, len: b.max.x - b.min.x, O: O.toArray(), cam: c.camera.getWorldPosition(new T.Vector3()).toArray() }; })`);
    check("MM (setup) a long thing (about 50 m), and a press point on its far end whose ray meets its plane 24–32 m from its origin", longOk && !!far?.at && far.dist > 24, { longOk, far });
    if (longOk && far?.at && far.dist > 24) {
      await page(`(await import('/lib/edit/build.js')).setTool('move'); (await import('/lib/edit/selection.js')).set(['mm-long', 'mm-stool']); return true;`);
      const L0 = pose("mm-long"), F0 = pose("mm-stool"), n0 = myActs().length;
      await gesture(far.at, [far.at[0] + 30, far.at[1] + 10]);
      await waitDisk(() => myActs().length === n0 + 1, 4000); await waitDisk(() => JSON.stringify(pose("mm-stool")) !== JSON.stringify(F0), 3000);
      const L1 = pose("mm-long"), F1 = pose("mm-stool");
      check("MM37 a group drag pressed on a large thing's far end (over 20 m from its origin) takes hold at the press: one act, both level, the same move",
        myActs().length === n0 + 1 && !!L1 && !!F1 && Math.abs(L1[1] - L0[1]) < 0.01 && Math.abs(F1[1] - F0[1]) < 0.01 && sameMove(F0, F1, L0, L1), { L0, L1, F0, F1, acts: actsSince(n0) });
      if (myActs().length === n0 + 1) { await undo(); await waitDisk(() => near(pose("mm-long"), L0)); }
      await onRecord("mm-long"); await onRecord("mm-stool"); await frames(3);
    }
  }
  check("errors: no page error", await evalJson(`__errs.length === 0`), await evalJson(`__errs`));
  bob.close();
} catch (e) { check("the run threw", false, String(e?.stack ?? e)); }
console.log(`[build-probe] ${tally.passed} passed, ${tally.failed} failed`);
await cleanup(tally.failed ? 1 : 0);
process.exit(tally.failed ? 1 : 0);
