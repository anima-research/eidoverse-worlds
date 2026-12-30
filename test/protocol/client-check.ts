// gate: lane=browser
// test/protocol/client-check.ts — the editor's log-folding client in a real browser: build mode in a world sends requests, folds the log and
// waits for the authority. One headless Chromium against a scratch sequencer (test/harness/harness.ts scratchBench: scratch port,
// scratch WORLDS_DIR, its own profile; never 8968/8970). test:protocol's `client` suite runs it under a host's flock + perf
// guard only when PROTOCOL_HEADLESS_LOCK and PROTOCOL_PERF_GUARD are set (test/gate/run.ts); otherwise unguarded
//
//   B   boot: the page knows it's in a world; its own fold of the log stream = the log on disk (digest)
//   P   place from the Build tab's ghost: one `create` act, then the page's own fold draws it (that nothing showed before
//       the authority answered is not checked here)
//   G   a gizmo drag is presence until release: ONE act, `set transform` with expect on where it started
//   HP  at a helm, P won't start photo mode and a photo mode started anyway ends (the helm owns the keys and camera)
//   CL  nearbyClimb follows a route's changes: found, gone when disabled, found where its points moved
//   KU  U opens People Here; Ctrl+U (the browser's view-source) does not (review r3 F9)
//   U   Ctrl+Z is the authority's undo {act} of MY act; Ctrl+Shift+Z redoes (undo of my undo)
//   C   undo refused when someone changed it since: nothing written, the refusal shown in plain words (the agents' beside them)
//   X   Esc mid-drag: the thing goes back, and nothing is written (0 acts)
//   L   a lock refusal (the cup rides a table someone else locked): the dialog offers Move anyway; it re-sends the
//       SAME request with throughLock: the log has one act, the lock is still on
//   D   duplicate (Alt+D) is create {from: <thing>}: one act
//   M   deleting two selected things is ONE batch act
//   S   Save as blueprint is the authority's publish; its tile places a copy (create {from: <hash>})
//   EG  the builder's grid: builder mode only, Viewport ▾ grid, on the ground's level
//   …and the later sections (H lock icons, K my own lock, V basic, F mesh drag, I Inspector … CP chat parity, CW World
//   Settings, EK Esc/Tab/F11), each headed where it starts
// The writes go through the real edit code (build.js, gizmo.js, inspect.js, edit/panels.js); a few gestures are driven
// at their seams (TransformControls' own events, the panel's buttons, synthetic keydowns).
// @ts-nocheck
import fs from "node:fs";
import path from "node:path";
import { scratchBench, mkCheck, sleep } from "../harness/harness.ts";
import { readLog, fold, digest } from "../../shared/protocol/fold.js";
import { refusalText } from "../../shared/protocol/refusal.js";

const ENGINE = path.resolve(import.meta.dir, "../..");
const ME = "editbot", WORLD = "edit4";
process.env.TRUST_NAMES = "1"; // a private test server: the name editbot is the account local:editbot (server/config.ts)
const CRATE = "eidoverse/assets/models/crate_large_blue.glb", RED = "eidoverse/assets/models/crate_large_red.glb";
let worldsDir = "";
import { idAliases, inPage } from "../harness/id-alias.ts";
import { pause, tryUntil, pageWaiter, WAIT_SCALE } from "../gate/wait.ts";
import { helloOf } from '../../shared/protocol/hello.js';
// R 10-17: the scene's names ride as placeholders and minted ids — bob's through IDS (node), the page's own through the page
// helper (pageIds); every expression sent to the page reads the quoted names as ids (inPage)
const IDS = idAliases();
const NAMES = ["cup", "tbl", "plinth", "pebble", "pv", "pt", "ststool", "ststool-seat", "bell", "msa", "msb", "msc", "msd", "mse", "hphull", "hphull-helm", "clrung"];
const { cdp, evalJson: evalRaw, boot, pageErrors, cleanup, die, BASE, SCRATCH } = await scratchBench("client", {
  prepare: (scratch) => {
    worldsDir = path.join(scratch, "worlds"); fs.mkdirSync(worldsDir, { recursive: true });
    const r = Bun.spawnSync(["bun", "tools/world.ts", "found", WORLD, "--owner", ME, "--title", "client check"], { cwd: ENGINE, env: { ...process.env, WORLDS_DIR: worldsDir, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } });
    if (r.exitCode !== 0) throw new Error("founding failed: " + r.stderr.toString());
  },
});
const evalJson = (expr: string) => evalRaw(inPage(expr, NAMES, IDS.map));
const { check: check0, tally } = mkCheck();
const check = (name: string, ok: any, detail?: any) => check0(name, !!ok, detail === undefined ? "" : typeof detail === "string" ? detail.slice(0, 600) : (JSON.stringify(detail) ?? "").slice(0, 600));
const LOG = () => path.join(worldsDir, WORLD, "world.jsonl");
const entries = () => readLog(fs.readFileSync(LOG()));
// my identity is the founder's opaque id (round-2 R1): the actor of the world's founding act
const MY = () => entries().find((e: any) => e?.kind === "request" && e.verb === "create-world")?.actor;
// my acts that CHANGED something: a refused request is never appended; myRefused counts the legacy shape, so
// "nothing was written" below means no change and no entry
// A request and what it changed are two lines, each synced: an act counts once its change is there too, or a slow disk
// shows the act and not yet what it did (K6, 12-30).
const myActs = () => entries().map((e, seq) => ({ e, seq })).filter(({ e, seq }, _, all) => e?.kind === "request" && e.actor === MY() && !e.body?.refused && seq < all.length - 1);
const myRefused = () => entries().filter((e) => e?.kind === "request" && e.actor === MY() && e.body?.refused).length;
const disk = () => fold(entries());
const waitFor = pageWaiter(evalJson);
// a thing as the page's scene holds it (realize/models.js): absent, reserved (null: its model still loading), placeholder
// (a sized stand-in) or realized. The fold having it is not the scene holding it: selection and seats take any object
// (a stand-in too), a ray at a model's face needs the model. ST and HP wait for the seat point as trySitOn reads it (a stand-in
// counts); the selection and ray rows ask for realized.
const realizedHost = (ids: string[]) => `import('/lib/world.js').then((w) => [${ids.map((id) => `'${id}'`).join(", ")}].map((id) =>
  !w.entities.has(id) ? 'absent' : !w.entities.get(id) ? 'reserved' : w.entities.get(id).userData?.placeholder ? 'placeholder' : 'realized'))`;
const allRealized = (ids: string[]) => waitFor(`${realizedHost(ids)}.then((h) => h.every((s) => s === 'realized'))`);
const hostsOf = async (ids: string[]) => { const h = await evalJson(realizedHost(ids)); return Object.fromEntries(ids.map((id, i) => [id, h?.[i] ?? null])); };   // for a row's detail
// a seat as trySitOn finds it (local-body.js nearestSeat): its world point, null until the socket is folded and its host has an object (world.js socketWorldPos)
const seatAt = (sock: string, host: string) => `Promise.all([import('/lib/world.js'), import('three'), ${realizedHost([host])}]).then(([w, T, h]) => ({ host: h[0], sock: !!w.seatSocket('${sock}'), at: w.socketWorldPos('${sock}', new T.Vector3())?.toArray() ?? null }))`;
const waitDisk = async (pred: () => boolean, ms = 8000) => (await tryUntil("the log on disk", pred, { ms })) !== undefined;
// a press is a keydown AND a keyup: a held D (Alt+D) or Delete would otherwise walk the body on, and the view with it
const key = (code: string, mods: any = {}) => { const m = Object.entries(mods).map(([k, v]) => `${k}: ${v}`).join(", ");
  return evalJson(`dispatchEvent(new KeyboardEvent('keydown', { code: '${code}', key: '${code}', bubbles: true, ${m} })), dispatchEvent(new KeyboardEvent('keyup', { code: '${code}', key: '${code}', bubbles: true, ${m} })), true`); };
const page = (js: string) => evalJson(`(async () => { ${js} })()`);
// a barrier for "nothing was written": the page's own read-only request, on the same socket; the authority answers in
// order and writes before it replies, so once this reply is back, a write the page sent before it is on disk
const barrier = () => page(`return (await (await import('/lib/net.js')).sendRequest('help', {})).ok === true;`);
// the centre dialog and the Hierarchy, as a person sees them
const dlgTitle = `(document.querySelector('#confirm-center #cc-title')?.textContent ?? null)`;
const dlgBtns = `[...document.querySelectorAll('#confirm-center .cc-btns button')].map((b) => b.textContent)`;
// the card counts no press in its first moment (confirm-center.js ARM_MS): a person's press comes once it can be answered
const dlgArmed = () => waitFor(`document.querySelector('#confirm-center')?.dataset.armed !== undefined`);
const dlgClick = async (re: string) => { await dlgArmed(); return evalJson(`[...document.querySelectorAll('#confirm-center .cc-btns button')].find((b) => /${re}/.test(b.textContent))?.click(), true`); };
const hier = `document.querySelector('[data-frame="hierarchy"]')`;
const lockBtn = (id: string) => `[...${hier}.querySelectorAll('.sp-tree-row')].find((r) => r.dataset.id === ${JSON.stringify(id)})?.querySelector('.sp-lock')`;
const posX = (id: string) => `import('/lib/world.js').then((m) => m.entities.get('${id}')?.position.x)`;

let gpuNote = "";
try {
  // ---- a second builder over a plain socket (an agent's view: it still reads the projection) ----
  const bob = new WebSocket(BASE.replace("http", "ws") + "/ws"); const replies = new Map(); let rn = 0;
  let BOB = "";   // bob's identity: the opaque id his snapshot tells him (round-2 R1); a role is granted to it, never to "bob"
  bob.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); if (m.type === "reply") replies.get(m.id)?.(m.reply); if (m.type === "snapshot" && m.actor) BOB = m.actor; };
  await new Promise((r, j) => { bob.onopen = r; bob.onerror = j; });
  const bobReq = (verb: string, args: any) => new Promise<any>((res) => { const id = `b${++rn}`; replies.set(id, (r: any) => res(IDS.back(r))); bob.send(JSON.stringify({ type: "request", id, verb, args: IDS.out(verb, args) })); setTimeout(() => res({ ok: false, refused: { code: "timeout" } }), 6000); });

  const booted = await boot(`${BASE}/?name=${ME}&world=${WORLD}`, {
    init: `window.__gaps = []; { const w = console.warn.bind(console); console.warn = (...a) => { if (/\\[replica\\] can't continue this client's cut \\(gap /.test(String(a[0]))) __gaps.push(String(a[0])); return w(...a); }; }
    // every reader runs under a catch-all that lands in console.error (state.js subscribers, the realizer's report()), so a
    // frozen-write throw (C7a: the fold's records are frozen on a dev host) never reaches the window's error event: catch it here.
    // three.js's WebGPU destroyAttribute TypeError on sky dispose is not a reader's and is filtered by its message.
    window.__cerr = []; { const e = console.error.bind(console); console.error = (...a) => { const t = a.map((x) => (x && x.stack) ? String(x.stack) : String(x)).join(' '); if (/read only|not extensible|Cannot (add|delete|assign|define)|TypeError/.test(t) && !/destroyAttribute/.test(t)) __cerr.push(t.slice(0, 300)); return e(...a); }; }
    window.__refused = []; window.__asked = [];
    window.__v1sent = []; { const send = WebSocket.prototype.send; WebSocket.prototype.send = function (d) { try { const m = JSON.parse(d); if (m && m.type === 'verb') __v1sent.push(m.verb); } catch {} return send.call(this, d); }; }
    import('/lib/base.js').then((m) => { m.bus.on('edit-refused', (e) => __refused.push(e)); m.bus.on('edit-lock-asked', (e) => __asked.push(e)); });`,
  });
  check("boot: the client comes up", booted);
  if (!booted) await die(1, "the page never booted");
  check("B1 the page knows it's in a world (it adopted the cut)", await waitFor(`import('/lib/net.js').then((m) => m.replicaActive())`));
  // ---- KU: U opens People Here; Ctrl+U is the browser's (view-source), never this (review r3 F9) ----
  {
    const people = `import('/lib/ui/windows.js').then((m) => { const f = m.getFrame('chat'); const c = f?.sidePane?.('cols'); return { vis: !!f?.visible, open: !!c && !c.classList.contains('side-closed') }; })`;
    await page(`const m = await import('/lib/ui/windows.js'); const f = m.getFrame('chat'); const c = f?.sidePane?.('cols');
      if (c && !c.classList.contains('side-closed')) f.sidePane('tog')?.click(); f?.hide?.(); return true;`);
    const before = await evalJson(people);
    await key("KeyU", { ctrlKey: true }); await sleep(300);
    const ctrl = await evalJson(people);
    await key("KeyU"); await sleep(300);
    const plain = await evalJson(people);
    check("KU1 Ctrl+U leaves People Here alone; U alone opens it", !before.open && !ctrl.open && !ctrl.vis && plain.vis && plain.open, { before, ctrl, plain });
  }
  bob.send(JSON.stringify({ type: "join", hello: helloOf(), world: WORLD, id: "bob", avatar: "", replica: true })); await tryUntil("bob's snapshot names his id", () => BOB || undefined, { ms: 15000 });   // wait for the snapshot (a fixed wait raced it: the grant below went to roles: with no id)   // replica: a world speaks only to clients that fold its log (3c)
  check("(setup) the owner makes bob a builder", (await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('set', { id: '@world', component: 'roles:${BOB}', value: { role: 'builder' } })).ok;`)) === true && /^u-/.test(BOB));
  await evalJson(`import('/lib/edit/build.js').then((m) => (m.setBuildMode(true), true))`);
  check("B2 build mode opens (the owner may build)", await waitFor(`document.body.classList.contains('build-mode')`));

  // ---- P: place from the ghost ----
  let n0 = myActs().length;
  await page(`const b = await import('/lib/edit/build.js'); await b.holdGhost('${CRATE}', 'crate'); return b.hasGhost();`);
  await waitFor(`import('/lib/edit/build.js').then((m) => m.hasGhost())`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 760, y: 470 });
  await sleep(300);
  const under = await evalJson(`(() => { const e = document.elementFromPoint(760, 470); return e ? e.tagName + '#' + e.id + '.' + e.className : null; })()`);
  // the click the canvas listens for (build.js commitSpawn); dispatched on the canvas itself, since headless leaves the
  // boot splash and frames over the viewport
  await evalJson(`import('/lib/core.js').then((m) => (m.canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 760, clientY: 470 })), true))`);
  check("P1 a click places it: ONE create act, stamped with me", await waitDisk(() => myActs().length === n0 + 1 && myActs().at(-1).e.verb === "create"),
    { acts: myActs().slice(n0).map((a) => a.e.verb), refused: await evalJson(`__refused.map((r) => r.text)`), errs: await evalJson(`__errs`), ghost: await evalJson(`import('/lib/edit/build.js').then((m) => m.hasGhost())`), under });
  const crate = (() => { const a = myActs().at(-1); return a?.e.body?.args?.id; })();
  check("P2 the thing is in the page (its own fold drew it)", !!crate && await waitFor(`import('/lib/world.js').then((m) => m.entities.has('${crate}'))`), crate);

  // ---- G: gizmo drag-release = one act with expect ----
  await page(`(await import('/lib/scene-graph.js')).sceneSelect('${crate}'); (await import('/lib/edit/build.js')).setTool('move'); return true;`);
  check("G0 the gizmo attaches to it", await waitFor(`globalThis.__gizmo?.().attached === '${crate}'`));
  const start = disk().entities[crate].c.transform;
  // the drag adds 1 m to where the PAGE has the thing; a slow host may still be easing it in from where it was drawn, and
  // then the record lands off by that gap. Wait until the page agrees with the record; a page that never converges to
  // its own record is a client bug, so that is a row too.
  const pageX = () => evalJson(`import('/lib/world.js').then((m) => m.entities.get('${crate}')?.position.x ?? null)`);
  const settled = await waitFor(`import('/lib/world.js').then((m) => Math.abs((m.entities.get('${crate}')?.position.x ?? 1e9) - ${start.pos[0]}) < 1e-3)`);
  check("G (setup) the page has the crate where the record does before the drag", settled, { pageX: await pageX(), recordX: start.pos[0] });
  n0 = myActs().length;
  const drag = (dx: number, end = true) => evalJson(`(() => { const c = globalThis.__gizmo().controls; c.dispatchEvent({ type: 'dragging-changed', value: true });
    return import('/lib/world.js').then((m) => { c.object.position.x += ${dx}; c.dispatchEvent({ type: 'objectChange' }); ${end ? "c.dispatchEvent({ type: 'dragging-changed', value: false });" : ""} return true; }); })()`);
  await drag(1);
  check("G1 release = ONE act", await waitDisk(() => myActs().length === n0 + 1), myActs().slice(n0).map((a) => a.e.verb));
  const g = myActs().at(-1);
  const gReq = g?.e.body?.args;
  check("G2 …a set of the transform with expect on where the drag started (§3a)", g?.e.verb === "set" && gReq?.component === "transform" && JSON.stringify(gReq?.expect?.[0]?.value) === JSON.stringify(start), gReq);
  check("G3 …and it moved 1 m on the record", await waitDisk(() => Math.abs(disk().entities[crate].c.transform.pos[0] - (start.pos[0] + 1)) < 1e-3), { now: disk().entities[crate].c.transform.pos, from: start.pos, settled });

  // ---- U: undo and redo through the authority ----
  n0 = myActs().length;
  await key("KeyZ", { ctrlKey: true });
  check("U1 Ctrl+Z = undo {act} of my act", await waitDisk(() => myActs().length === n0 + 1 && myActs().at(-1).e.verb === "undo" && myActs().at(-1).e.body.args.act === g.seq), myActs().slice(n0).map((a) => a.e.body));
  check("U2 …it's back where it was", await waitDisk(() => JSON.stringify(disk().entities[crate].c.transform) === JSON.stringify(start)));
  const undoAct = myActs().at(-1).seq;
  // the authority writes before it replies: wait until the page has its reply (the act on its redo stack) before the key
  await waitFor(`globalThis.__editWrites().redo.at(-1) === ${undoAct}`);
  await key("KeyZ", { ctrlKey: true, shiftKey: true });
  check("U3 Ctrl+Shift+Z redoes: undo {act: <my undo>}", await waitDisk(() => myActs().at(-1).e.verb === "undo" && myActs().at(-1).e.body.args.act === undoAct && Math.abs(disk().entities[crate].c.transform.pos[0] - (start.pos[0] + 1)) < 1e-3), myActs().at(-1)?.e.body);
  check("U4 the page's drawing follows (its fold)", await waitFor(`import('/lib/world.js').then((m) => Math.abs(m.entities.get('${crate}').position.x - ${start.pos[0] + 1}) < 1e-3)`));
  const redoAct = myActs().at(-1).seq;
  await waitFor(`globalThis.__editWrites().undo.at(-1) === ${redoAct}`);
  await key("KeyZ", { ctrlKey: true });
  check("U5 Ctrl+Z after a redo undoes the redo (it went back on my undo stack)", await waitDisk(() => myActs().at(-1).e.verb === "undo" && myActs().at(-1).e.body.args.act === redoAct && JSON.stringify(disk().entities[crate].c.transform) === JSON.stringify(start)), myActs().at(-1)?.e.body);
  const undo2 = myActs().at(-1).seq;
  await waitFor(`globalThis.__editWrites().redo.at(-1) === ${undo2}`);
  await key("KeyZ", { ctrlKey: true, shiftKey: true });
  check("U6 …and redo again", await waitDisk(() => myActs().at(-1).e.body.args.act === undo2 && Math.abs(disk().entities[crate].c.transform.pos[0] - (start.pos[0] + 1)) < 1e-3), myActs().at(-1)?.e.body);
  await waitFor(`import('/lib/net.js').then((m) => Math.abs(m.replica.st.entities['${crate}'].c.transform.pos[0] - ${start.pos[0] + 1}) < 1e-3)`);
  // U7 (review 10-14 K1): two quick Ctrl+Z's undo TWO acts (Y then X) — the second press must not read the same top act,
  // be refused "already undone", and drop the act below it unseen
  { const p0 = disk().entities[crate].c.transform.pos[0]; const k = myActs().length;
    await drag(1); await waitDisk(() => myActs().length === k + 1); const x = myActs().at(-1).seq;
    await waitFor(`globalThis.__editWrites().undo.at(-1) === ${x}`);
    await drag(1); await waitDisk(() => myActs().length === k + 2); const y = myActs().at(-1).seq;
    await waitFor(`globalThis.__editWrites().undo.at(-1) === ${y}`);
    // both presses in ONE tick (key-repeat): awaiting between them let the local authority reply in between, which hid the bug
    await evalJson(`(() => { for (let i = 0; i < 2; i++) { dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyZ', key: 'z', ctrlKey: true, bubbles: true })); dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyZ', key: 'z', ctrlKey: true, bubbles: true })); } return true; })()`);
    const both = await waitDisk(() => myActs().length >= k + 4 && myActs().slice(k + 2).filter((a) => a.e.verb === "undo" && a.e.body?.refused === undefined).length === 2);
    const reqs = myActs().slice(k + 2).map((a) => a.e.body?.args?.act);
    check("U7 two quick Ctrl+Z's undo both acts (Y, then X), nothing dropped", await waitDisk(() => both && JSON.stringify(reqs) === JSON.stringify([y, x]) && Math.abs(disk().entities[crate].c.transform.pos[0] - p0) < 1e-3), { reqs, pos: disk().entities[crate].c.transform.pos[0], p0 });
    await waitFor(`globalThis.__editWrites().redo.length >= 2`); }

  // ---- Q: a Ctrl+Z pressed in the same tick as the release undoes THAT release (it waits for the authority's reply) ----
  { n0 = myActs().length; const before = JSON.stringify(disk().entities[crate].c.transform);
    await evalJson(`(() => { const c = globalThis.__gizmo().controls; c.dispatchEvent({ type: 'dragging-changed', value: true });
      return import('/lib/world.js').then((m) => { c.object.position.z += 1; c.dispatchEvent({ type: 'objectChange' }); c.dispatchEvent({ type: 'dragging-changed', value: false });
        dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyZ', key: 'KeyZ', ctrlKey: true, bubbles: true })); return true; }); })()`);
    const ok2 = await waitDisk(() => myActs().length === n0 + 2);
    const [rel, und] = myActs().slice(n0);
    check("Q1 release + Ctrl+Z in the same tick: the undo names the release, not the act before it", await waitDisk(() => ok2 && rel.e.verb === "set" && und.e.verb === "undo" && und.e.body.args.act === rel.seq && JSON.stringify(disk().entities[crate].c.transform) === before), myActs().slice(n0).map((a) => [a.seq, a.e.verb, a.e.body.args])); }

  // the hook's pattern is net.js's own resync warning, or the N rows watch for a line nothing prints
  const gapWarned = /console\.warn\(`\[replica\] can't continue this client's cut \(\$\{r\.why\}\)/.test(fs.readFileSync(path.join(ENGINE, "client/lib/net.js"), "utf8"));
  check("N0 by now (a create, a dozen moves, undos and redos) the replica never resynced on a seq gap (N1 checks again at the end)", gapWarned && await evalJson(`__gaps.length === 0`), { gapWarned, gaps: await evalJson(`__gaps.slice(0, 4)`) });

  // ---- C: undo refused when someone changed it since ----
  const moved = disk().entities[crate].c.transform;
  check("(setup) bob moves the crate after me", (await bobReq("set", { id: crate, component: "transform", value: { ...moved, pos: [moved.pos[0], moved.pos[1], moved.pos[2] + 2] } })).ok);
  await waitFor(`import('/lib/net.js').then((m) => Math.abs(m.replica.st.entities['${crate}'].c.transform.pos[2] - ${moved.pos[2] + 2}) < 1e-3)`);
  n0 = myActs().length; const r0 = await evalJson(`__refused.length`);
  await key("KeyZ", { ctrlKey: true });
  check("C1 Ctrl+Z on something bob changed since is refused", await waitFor(`__refused.length > ${r0} && __refused.at(-1).refused.code === 'conflict'`), await evalJson(`__refused.at(-1)`));
  const shown = await evalJson(`__refused.at(-1)`);
  check("C2 …nothing written, bob's move stands", myActs().length === n0 && Math.abs(disk().entities[crate].c.transform.pos[2] - (moved.pos[2] + 2)) < 1e-3, disk().entities[crate].c.transform.pos);
  // ship list 10-07: a person reads plain words (no code, no tool syntax: plainRefusal); the agents' words ride along as agentText
  check("C3 …and the person reads it in plain words (the agents' words kept beside them), naming who", /^Couldn't undo/.test(shown?.text ?? "") && !/\(conflict\)/.test(shown?.text ?? "") && shown?.agentText === refusalText("undo", { refused: shown?.refused }) && /bob changed it since/.test(JSON.stringify(shown?.refused?.skipped)), shown);

  // ---- X: Esc mid-drag writes nothing ----
  n0 = myActs().length; const here = disk().entities[crate].c.transform.pos;
  await drag(3, false);
  await key("Escape");
  check("X1 Esc puts it back where the log has it", await waitFor(`import('/lib/world.js').then((m) => Math.abs(m.entities.get('${crate}').position.x - ${here[0]}) < 1e-3)`));
  await evalJson(`(() => { globalThis.__gizmo().controls.dispatchEvent({ type: 'dragging-changed', value: false }); return true; })()`);
  const xb = await barrier();
  check("X2 …and the release after it wrote nothing (0 acts, past a later reply)", xb && myActs().length === n0, { barrier: xb, acts: myActs().slice(n0).map((a) => a.e.verb) });
  check("X3 Esc left the selection alone (it cancelled the drag, not the edit)", await evalJson(`import('/lib/scene-graph.js').then((m) => m.sceneSelected() === '${crate}')`));

  // ---- L: a lock refusal and Move anyway ----
  check("(setup) bob builds a table with a cup on it and locks the table", (await bobReq("create", { id: "tbl", model: RED, components: { transform: { pos: [6, 0, 0] }, label: "tbl" } })).ok
    && (await bobReq("create", { id: "cup", model: CRATE, components: { transform: { pos: [0, 1, 0], scale: [0.3, 0.3, 0.3] }, parent: { to: "tbl", order: "a0" } } })).ok
    && (await bobReq("set", { id: "tbl", component: "lock", value: true })).ok);
  check("L0 the page has the cup on the table", await waitFor(`import('/lib/world.js').then((m) => m.entities.get('cup')?.userData?.mountedTo === 'tbl')`, 12000));
  n0 = myActs().length; const a0 = await evalJson(`__asked.length`), rf0 = myRefused();
  await page(`(await import('/lib/edit/inspect.js')).commitEdit('cup', 'pos.x', 0.4); return true;`);
  check("L1 moving the cup on bob's locked table asks first: 'This is locked. Move anyway?'", await waitFor(`${dlgTitle} === 'This is locked. Move anyway?'`), await evalJson(dlgTitle));
  const body = await evalJson(`document.querySelector('#confirm-center #cc-body')?.textContent ?? ''`);
  check("L2 …saying in one line which thing is locked and by whom, no agent teaching (R, 10-04)", body === "It rides “tbl”, which is locked by bob."   /* the table by its label, never its id (R 10-17) */, body);
  check("L3 …and the refused try changed nothing, and nothing is on the record (a refusal appends nothing)", myActs().length === n0 && myRefused() === rf0, { refused: myRefused(), before: rf0 });
  await dlgClick("Move anyway");
  check("L4 Move anyway: ONE act, the same request with throughLock: true", await waitDisk(() => myActs().length === n0 + 1 && myActs().at(-1).e.body.args.throughLock === true && myActs().at(-1).e.body.args.id === IDS.of("cup")), myActs().slice(n0).map((a) => a.e.body.args));
  check("L5 …the cup moved, and the table is still locked", await waitDisk(() => Math.abs(disk().entities[IDS.of("cup")].c.transform.pos[0] - 0.4) < 1e-9 && disk().entities[IDS.of("tbl")].c.lock === true), [disk().entities[IDS.of("cup")].c.transform, disk().entities[IDS.of("tbl")].c.lock]);
  check("L6 the dialog's answer was recorded as yes", await evalJson(`__asked.length === ${a0 + 1} && __asked.at(-1).yes === true`));

  // ---- D: duplicate ----
  n0 = myActs().length;
  await page(`(await import('/lib/scene-graph.js')).sceneSelect('${crate}'); return true;`);
  await waitFor(`import('/lib/scene-graph.js').then((m) => m.sceneSelected() === '${crate}')`);
  await key("KeyD", { altKey: true });
  check("D1 Alt+D = create {from: <the thing>}: ONE act", await waitDisk(() => myActs().length === n0 + 1 && myActs().at(-1).e.verb === "create" && myActs().at(-1).e.body.args.from === crate), myActs().slice(n0).map((a) => a.e.body.args));
  const dupOf = (st) => Object.keys(st.entities).find((k) => k !== crate && k !== IDS.of("cup") && st.entities[k].c.model === st.entities[crate].c.model);
  await waitDisk(() => !!dupOf(disk()));   // the request entry lands before the change that makes the copy (slow CI, 10-29)
  const st1 = disk(); const dup = dupOf(st1);   // the stored model: the door keeps CRATE as its content address
  check("D2 …a copy 0.5 m along x, drawn in the page", !!dup && Math.abs(st1.entities[dup].c.transform.pos[0] - st1.entities[crate].c.transform.pos[0] - 0.5) < 1e-6 && await allRealized([dup]), { dup, host: dup ? await hostsOf([dup]) : null });

  // ---- D3: a late reply doesn't undo a newer pick. The copy is selected 400 ms after its reply; a person who has picked
  // something else by then keeps it ----
  // D1's copy is selected 400 ms after ITS reply, and nothing has been picked since D1, so that select may still be due.
  // Re-selecting the crate alone is no change and leaves D1's mark standing; clear first (as CD3 does), so D1's select stands down
  { await page(`(await import('/lib/edit/selection.js')).clear(); (await import('/lib/scene-graph.js')).sceneSelect('${crate}'); return true;`);
    // Alt+D and the pick in ONE page task: the duplicate's reply can't be handled before the task ends, so the pick is
    // always made while the request is in flight, before the copy's select is even armed. Sent as two evals, a slow page
    // could take the reply and run the 400 ms select between them, and the pick would land after it (CI, 3 of 48).
    // beforePick: what Alt+D duplicated, the crate
    const nd = myActs().length;
    const beforePick = await page(`const s = await import('/lib/scene-graph.js'); const k = { code: 'KeyD', key: 'KeyD', altKey: true, bubbles: true };
      dispatchEvent(new KeyboardEvent('keydown', k)); dispatchEvent(new KeyboardEvent('keyup', k)); const was = s.sceneSelected(); s.sceneSelect('${IDS.of("cup")}'); return was;`);
    await waitDisk(() => myActs().length === nd + 1);
    // the setup, asserted (bot #155): the copy exists and is drawn, so its 400 ms select (armed by the reply) is really armed
    const dupOf3 = (st) => Object.keys(st.entities).find((k) => k !== crate && k !== dup && k !== IDS.of("cup") && st.entities[k].c.model === st.entities[crate].c.model);
    const armed = await waitDisk(() => !!dupOf3(disk())) && await waitFor(`import('/lib/world.js').then((m) => m.entities.has('${dupOf3(disk())}'))`)
      && await waitFor(`globalThis.__editWrites().undo.at(-1) === ${myActs().at(-1)?.seq}`);   // the page has the reply that armed the select
    // past the copy's select: a 400 ms page timer set now is due after the one the reply armed (same delay, armed earlier),
    // and timers run in due order, so once ours has fired the copy's has run, however late the page's timers are
    await evalJson(`(globalThis.__d3Past = false, setTimeout(() => { globalThis.__d3Past = true; }, 400), true)`);
    const past = await waitFor(`globalThis.__d3Past === true`);
    check("D3 a duplicate's late select doesn't replace what was picked after it (the copy landed and was drawn first)", armed && beforePick === crate && past && await evalJson(`import('/lib/scene-graph.js').then((m) => m.sceneSelected() === '${IDS.of("cup")}')`), { armed, beforePick, past, selection: await evalJson(`import('/lib/edit/panels.js').then((m) => m.selection())`) });
    const st3 = disk(); const extra = Object.keys(st3.entities).filter((k) => !st1.entities[k] && st3.entities[k].c.model === st3.entities[crate].c.model);
    for (const x of extra) await page(`(await import('/lib/net.js')).sendRequest('delete', { id: '${x}' }); return true;`).catch(() => null);
    await waitDisk(() => extra.every((x) => !disk().entities[x])); }

  // ---- M: multi-delete is one batch ----
  n0 = myActs().length;
  check("M setup: both things are realized on my page before I select them", await allRealized([crate, dup]), await hostsOf([crate, dup]));
  await page(`(await import('/lib/scene-graph.js')).sceneSelect('${crate}'); (await import('/lib/base.js')).bus.emit('edit-extend', '${dup}'); return true;`);
  check("M0 two things selected", await waitFor(`import('/lib/edit/panels.js').then((m) => m.selection().length === 2)`), await evalJson(`import('/lib/edit/panels.js').then((m) => m.selection())`));
  await key("Delete");
  check("M1 Delete on both = ONE act, a batch of two deletes", await waitDisk(() => myActs().length === n0 + 1 && myActs().at(-1).e.verb === "batch" && myActs().at(-1).e.body.args.requests.length === 2), myActs().slice(n0).map((a) => a.e.body.args));
  // the act and its change are two appends (shared/protocol/authority/writes.js changeEntry): M1 waits for the act, so the
  // change may not be on disk yet — wait for it too
  check("M2 …both are gone, on disk and in the page", await waitDisk(() => !disk().entities[crate] && !disk().entities[dup]) && await waitFor(`import('/lib/world.js').then((m) => !m.entities.has('${crate}') && !m.entities.has('${dup}'))`),
    { onDisk: [crate, dup].filter((id) => disk().entities[id]), inPage: await evalJson(`import('/lib/world.js').then((m) => ['${crate}', '${dup}'].filter((id) => m.entities.has(id)))`) });
  n0 = myActs().length;
  await key("KeyZ", { ctrlKey: true });
  check("M3 one Ctrl+Z brings both back", await waitDisk(() => myActs().length === n0 + 1 && !!disk().entities[crate] && !!disk().entities[dup]));

  // ---- S: Save as blueprint, and a copy from its tile ----
  await evalJson(`document.querySelector('.edit-tab[data-tab="build"]')?.click(), true`);
  // Bob made the table in L, moments ago, and its model may still be loading. The button can also still show the earlier
  // selection until the next paint: S0 reads the selection too, because the click uses it.
  check("S setup: my page has drawn the table", await allRealized(["tbl"]), await hostsOf(["tbl"]));
  await page(`(await import('/lib/scene-graph.js')).sceneSelect('tbl'); return true;`);
  const bf = `document.querySelector('[data-frame="build"]')`;
  check("S0 Build › Blueprints offers 'save as blueprint' for the selection", await waitFor(`import('/lib/edit/panels.js').then((m) => m.selection().join() === 'tbl' && [...${bf}.querySelectorAll('.sp-btn')].some((b) => /save as blueprint/.test(b.textContent) && !b.disabled))`),
    await evalJson(`import('/lib/edit/panels.js').then((m) => m.selection())`));
  n0 = myActs().length;
  await evalJson(`[...${bf}.querySelectorAll('.sp-btn')].find((b) => /save as blueprint/.test(b.textContent)).click(), true`);
  // it asks for a name (review 10-07 S5); the person types one and saves
  check("S1a it asks for a name first", await waitFor(`!!document.querySelector('#confirm-center input')`, 3000));
  await dlgArmed();
  await evalJson(`(() => { const i = document.querySelector('#confirm-center input'); if (!i) return false; i.value = 'tbl'; document.querySelector('#confirm-center .cc-ok').click(); return true; })()`);
  check("S1 it is the authority's publish: ONE act", await waitDisk(() => myActs().length === n0 + 1 && myActs().at(-1).e.verb === "publish"), myActs().slice(n0).map((a) => a.e.verb));
  const libOf = () => Object.keys(disk().entities["@world"].c).find((k) => k.startsWith("blueprints:"));
  await waitDisk(() => !!libOf());
  const lib = libOf();
  check("S2 …this world's library has it (2 parts: the table and its cup)", await waitDisk(() => !!lib && disk().entities["@world"].c[lib].parts === 2), lib && disk().entities["@world"].c[lib]);
  check("S3 …and its tile shows in 'saved here'", await waitFor(`[...${bf}.querySelectorAll('.sp-tile')].some((t) => t.textContent.trim() === 'tbl')`));
  n0 = myActs().length;
  await evalJson(`[...${bf}.querySelectorAll('.sp-tile')].find((t) => t.textContent.trim() === 'tbl').click(), true`);
  check("S4 the tile places a copy: create {from: <hash>}, ONE act", await waitDisk(() => myActs().length === n0 + 1 && myActs().at(-1).e.verb === "create" && /^sha256:/.test(myActs().at(-1).e.body.args.from)), { acts: myActs().slice(n0).map((a) => a.e.body.args), refused: await evalJson(`__refused.slice(-2).map((r) => r.text)`), errs: await evalJson(`__errs`),
    tiles: await evalJson(`[...${bf}.querySelectorAll('.sp-tile')].map((t) => [t.textContent.trim(), t.disabled])`) });   // a red S4 once said only [] (#260, Windows)

  // ==== research 44: polish for R's first test ====

  // ---- H: the lock icon on each Hierarchy row (builders and owners toggle it; it shows others' locks live) ----
  await evalJson(`document.querySelector('.edit-tab[data-tab="hierarchy"]')?.click(), true`);
  check("H0 the crate's Hierarchy row has a lock icon, open", await waitFor(`!!${lockBtn(crate)} && !${lockBtn(crate)}.classList.contains('on') && !${lockBtn(crate)}.disabled`),
    await evalJson(`[...${hier}?.querySelectorAll('.sp-tree-row') ?? []].map((r) => r.dataset.id + ':' + (r.querySelector('.sp-lock')?.className ?? '-'))`));
  n0 = myActs().length;
  await evalJson(`${lockBtn(crate)}.click(), true`);
  check("H1 a click on it is ONE act: set lock true", await waitDisk(() => myActs().length === n0 + 1 && myActs().at(-1).e.body.args.component === "lock" && myActs().at(-1).e.body.args.id === crate && disk().entities[crate].c.lock === true), myActs().slice(n0).map((a) => a.e.body.args));
  check("H2 …and the icon reads locked", await waitFor(`${lockBtn(crate)}?.classList.contains('on')`));
  check("H3 a lock someone else set shows on its row (bob's table)", await waitFor(`${lockBtn("tbl")}?.classList.contains('on')`));
  check("(setup) bob unlocks his table", (await bobReq("delete", { id: "tbl", component: "lock" })).ok);
  check("H4 …and his unlock shows live", await waitFor(`${lockBtn("tbl")} && !${lockBtn("tbl")}.classList.contains('on')`));

  // ---- K: my own lock asks too: "This is locked. Move anyway?" with ✓ / ✕ / 🔓 ----
  await page(`(await import('/lib/scene-graph.js')).sceneSelect('${crate}'); (await import('/lib/edit/build.js')).setTool('move'); return true;`);
  check("K0 the gizmo attaches to a thing I locked myself (the authority asks; the client no longer blocks the drag)", await waitFor(`globalThis.__gizmo?.().attached === '${crate}'`), await evalJson(`globalThis.__gizmo?.().attached ?? null`));
  const kStart = disk().entities[crate].c.transform;
  n0 = myActs().length;
  await drag(1);
  check("K1 the release asks: 'This is locked. Move anyway?'", await waitFor(`${dlgTitle} === 'This is locked. Move anyway?'`), await evalJson(dlgTitle));
  check("K2 …with three choices, in R's order", JSON.stringify(await evalJson(dlgBtns)) === JSON.stringify(["✓ Move anyway", "✕ Cancel", "🔓 Unlock, then Move"]), await evalJson(dlgBtns));
  await dlgClick("Cancel");
  check("K3 ✕ Cancel: it snaps back to where the log has it", await waitFor(`${posX(crate)}.then((x) => Math.abs(x - ${kStart.pos[0]}) < 1e-3)`), await evalJson(posX(crate)));
  await sleep(800);
  check("K4 …and nothing was written (0 acts), the lock still on", myActs().length === n0 && disk().entities[crate].c.lock === true, myActs().slice(n0).map((a) => a.e.body.args));
  await drag(1);
  await waitFor(`${dlgTitle} === 'This is locked. Move anyway?'`);
  await dlgClick("Unlock");
  check("K5 🔓 Unlock: TWO acts, the unlock and then the move (no throughLock)", await waitDisk(() => myActs().length === n0 + 2), myActs().slice(n0).map((a) => a.e.body.args));
  const [ul, mv] = myActs().slice(n0);
  check("K6 …the first deletes the lock, the second moves it; it's unlocked and 1 m along", ul?.e.verb === "delete" && ul?.e.body.args.component === "lock" && mv?.e.verb === "set" && mv?.e.body.args.throughLock === undefined
    && !("lock" in disk().entities[crate].c) && Math.abs(disk().entities[crate].c.transform.pos[0] - (kStart.pos[0] + 1)) < 1e-3, [ul?.e.body.args, mv?.e.body.args]);
  await waitFor(`globalThis.__editWrites().undo.at(-1) === ${mv?.seq}`);
  await key("KeyZ", { ctrlKey: true });
  check("K7 Ctrl+Z undoes the move first (the lock stays off)", await waitDisk(() => myActs().at(-1).e.verb === "undo" && myActs().at(-1).e.body.args.act === mv?.seq && Math.abs(disk().entities[crate].c.transform.pos[0] - kStart.pos[0]) < 1e-3 && !("lock" in disk().entities[crate].c)), myActs().at(-1)?.e.body);
  await waitFor(`globalThis.__editWrites().undo.at(-1) === ${ul?.seq}`);
  await key("KeyZ", { ctrlKey: true });
  check("K8 …and the next Ctrl+Z puts the lock back", await waitDisk(() => myActs().at(-1).e.body.args.act === ul?.seq && disk().entities[crate].c.lock === true), myActs().at(-1)?.e.body);
  n0 = myActs().length;
  await page(`(await import('/lib/scene-graph.js')).sceneSelect('${crate}'); return true;`);
  await waitFor(`import('/lib/scene-graph.js').then((m) => m.sceneSelected() === '${crate}')`);
  await key("Delete");
  check("K9 Delete on a locked thing asks 'This is locked. Delete anyway?'", await waitFor(`${dlgTitle} === 'This is locked. Delete anyway?'`), await evalJson(dlgTitle));
  check("K10 …its first choice says so", (await evalJson(dlgBtns))?.[0] === "✓ Delete anyway", await evalJson(dlgBtns));
  await dlgClick("Delete anyway");
  check("K11 ✓ Delete anyway: ONE act, the delete with throughLock", await waitDisk(() => myActs().length === n0 + 1 && myActs().at(-1).e.verb === "delete" && myActs().at(-1).e.body.args.throughLock === true && !disk().entities[crate]), myActs().slice(n0).map((a) => a.e.body.args));
  await waitFor(`globalThis.__editWrites().undo.at(-1) === ${myActs().at(-1).seq}`);
  await key("KeyZ", { ctrlKey: true });
  check("K12 Ctrl+Z brings it back, still locked", await waitDisk(() => !!disk().entities[crate] && disk().entities[crate].c.lock === true) && await waitFor(`import('/lib/world.js').then((m) => m.entities.has('${crate}'))`, 12000));

  // ---- V: a basic-role participant (who can't lift locks) gets the refusal, no buttons ----
  { const r0 = await evalJson(`__refused.length`);
    await evalJson(`(async () => { const n = await import('/lib/net.js'); globalThis.__wasRights = n.net.myRights; n.net.myRights = { ...n.net.myRights, role: 'basic', rank: 0, permissions: [] };
      const t = (await import('/lib/edit/writes.js')).compsOf('${crate}').transform;
      globalThis.__vis = (await import('/lib/edit/writes.js')).send({ verb: 'set', args: { id: '${crate}', component: 'transform', value: { ...t, pos: [t.pos[0] + 2, t.pos[1], t.pos[2]] } } }, { what: 'move ${crate}' });
      return true; })()`);
    const refusedV = await waitFor(`__refused.length > ${r0} && __refused.at(-1).refused.code === 'locked'`);
    const dialogV = await evalJson(`!!document.querySelector('#confirm-center')`);
    check("V1 a basic-role participant's move of a locked thing: the refusal, in a person's words (the agents' beside them), and no dialog", refusedV && !dialogV && /^Couldn't move/.test(await evalJson(`__refused.at(-1).text`)) && (await evalJson(`__refused.at(-1).agentText`))?.startsWith(`move ${crate} refused by the authority (locked)`), { dialogV, last: await evalJson(`__refused.at(-1)`) });
    if (dialogV) await dlgClick("Cancel");
    await page(`const n = await import('/lib/net.js'); n.net.myRights = { ...globalThis.__wasRights, role: 'basic', rank: 0, permissions: [] }; (await import('/lib/base.js')).bus.emit('your-rights', n.net.myRights); return true;`);
    // the panel closes with builder mode, and a closed panel isn't painted: its last row may still hold the lock, where nobody can click it
    check("V2 …demotion closes builder mode and leaves no clickable Hierarchy lock icon", await waitFor(`import('/lib/edit/build.js').then((b) => !b.isBuilding() && (!(${lockBtn(crate)}) || (${lockBtn(crate)}).disabled === true || !(${lockBtn(crate)}).getClientRects().length))`), await evalJson(`import('/lib/edit/build.js').then((b) => ({ building: b.isBuilding(), lock: ${lockBtn(crate)}?.outerHTML ?? null }))`));
    await page(`(await import('/lib/edit/build.js')).toggleBuildMode(); return true;`);
    const v2b = await evalJson(`(() => {
      const painted = (el) => !!el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0;
      const createMenu = document.querySelector('.edit-menus [data-menu="create"]');
      const undoBtn = [...document.querySelectorAll('.edit-top .edit-btn')].find((b) => /undo/.test(b.textContent ?? ''));
      return {
        tools: [...document.querySelectorAll('.edit-tools .edit-tool')].filter(painted).map((b) => b.dataset.tool),
        undoPainted: painted(undoBtn),
        createExists: !!createMenu,
        createPainted: painted(createMenu),
        vbarHidden: !!document.querySelector('.edit-viewbar')?.hidden,
        viewHidden: !!document.querySelector('.edit-viewbtns')?.hidden,
      };
    })()`);
    check("V2b read-only inspector mode (no build permission) hides Create, Undo, transform tools, and viewport chrome (painted), keeping Select (#562)",
      v2b.tools.length === 1 && v2b.tools[0] === 'select' && v2b.undoPainted === false && v2b.createExists === true && v2b.createPainted === false && v2b.vbarHidden === true && v2b.viewHidden === true, v2b);
    await page(`(await import('/lib/edit/build.js')).setReadOnlyMode(false, { quiet: true }); return true;`);
    // V2c (#562 phone inspector): at 390×844, leave isn't covered by #command-bar-pill, and opening Chat via ••• → Chat
    // shows a floating chat box on screen with height > 0 on both Objects and Details tabs.
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await waitFor(`innerWidth === 390 && innerHeight === 844`);
    await page(`(await import('/lib/edit/build.js')).toggleBuildMode(); return true;`);
    await waitFor(`!document.querySelector('.edit-ro-tabs')?.hidden`);
    const v2c = await page(`const W = await import('/lib/ui/windows.js');
      const leave = document.querySelector('.edit-ro-leave');
      const lr = leave?.getBoundingClientRect();
      const hit = lr ? document.elementFromPoint(lr.left + lr.width / 2, lr.top + lr.height / 2) : null;
      const pill = document.getElementById('command-bar-pill')?.getBoundingClientRect();
      document.querySelector('#dock .dock-more')?.click();
      document.querySelector('#dock button[data-toggles="chat"]')?.click();
      const box = () => { const c = W.getFrame('chat'); const r = c?.el.getBoundingClientRect();
        return { vis: !!c?.visible, docked: !!c?.docked, x: r ? Math.round(r.left) : -1, y: r ? Math.round(r.top) : -1, w: r ? Math.round(r.width) : 0, h: r ? Math.round(r.height) : 0 }; };
      const onObj = box();
      document.querySelector('.edit-ro-tab[data-ro-tab="inspector"]')?.click();
      const onDet = box();
      return { leaveOk: !!leave && (hit === leave || leave.contains(hit)), hitId: hit?.id || hit?.className || null,
        lr: lr && [Math.round(lr.left), Math.round(lr.top), Math.round(lr.width), Math.round(lr.height)],
        pill: pill && [Math.round(pill.left), Math.round(pill.top), Math.round(pill.width), Math.round(pill.height)],
        onObj, onDet };`);
    const onScreen = (b: any) => b?.vis === true && b?.docked === false && b.w > 40 && b.h > 40 && b.x >= 0 && b.y >= 0 && b.x + b.w <= 390 && b.y + b.h <= 844;
    check("V2c phone inspector (390×844): leave isn't covered by lantern-pill, and ••• → Chat opens on screen with height > 0 on Objects & Details (#562)",
      v2c?.leaveOk === true && onScreen(v2c?.onObj) && onScreen(v2c?.onDet), v2c);
    await page(`(await import('/lib/edit/build.js')).setReadOnlyMode(false, { quiet: true }); return true;`);
    await cdp.send("Emulation.clearDeviceMetricsOverride", {});
    await waitFor(`innerWidth >= 1000`);
    await page(`const n = await import('/lib/net.js'); n.net.myRights = globalThis.__wasRights; (await import('/lib/base.js')).bus.emit('your-rights', n.net.myRights); (await import('/lib/edit/build.js')).setBuildMode(true); return true;`);
    check("V3 an owner's are clickable again", await waitFor(`${lockBtn(crate)}?.disabled === false`)); }

  // ---- F: the mesh drag of a mounted child moves it in the world's frame (the old frame bug) ----
  // A low plinth (below eye level, so its top is what the pointer meets), turned 90° and scaled 0.6×, with a pebble
  // riding it. The drag keeps its grab offset in WORLD space, so the pebble's world displacement equals the pointer's
  // on the plinth's top. The old code added a world point to a local offset and set it as the local position (so the
  // pebble moved by R·0.6·that, the wrong way), and its ray could hit the pebble itself (it is drawn inside the plinth).
  { const roots = Object.keys(disk().entities).filter((k) => k !== "@world" && !disk().entities[k].c.parent);
    check("(setup) the owner clears the field (everything placed so far, through its locks: some are the owner's, owners-only since recut B2), so only the plinth is under the pointer", await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('batch', { requests: ${JSON.stringify(roots)}.map((id) => ({ verb: 'delete', args: { id } })), throughLock: true })).ok;`), roots);
    // the view must hold still while the test aims (the body may still be settling, and the camera chases it)
    const camNow = () => evalJson(`import('/lib/core.js').then((c) => { c.camera.updateMatrixWorld(); return c.camera.matrixWorld.elements.map((v) => +v.toFixed(4)).join(); })`);
    const settle = async () => { let last = await camNow(), same = 0; for (let i = 0; i < 60 && same < 5; i++) { await sleep(200); const now = await camNow(); same = now === last ? same + 1 : 0; last = now; } return same >= 5; };
    check("(setup) the view holds still", await settle());
    // the nearest spot ahead where both the plinth's foot and the pebble on it are in view
    const G = await evalJson(`import('/lib/core.js').then((c) => { const T = c.THREE; const cam = c.camera; const f = cam.getWorldDirection(new T.Vector3()); f.y = 0; f.normalize();
      const o = cam.getWorldPosition(new T.Vector3());
      for (let d = 3; d <= 24; d += 0.5) { const g = o.clone().addScaledVector(f, d); g.y = 0;
        if ([g.clone().project(cam), g.clone().setY(1.6).project(cam)].every((s) => Math.abs(s.x) < 0.8 && Math.abs(s.y) < 0.8 && s.z < 1)) return [g.x, g.z]; }
      return { cam: o.toArray(), dir: cam.getWorldDirection(new T.Vector3()).toArray() }; })`);
    check("(setup) a spot in view for the plinth", Array.isArray(G), G);
    const [px, pz] = Array.isArray(G) ? G : [start.pos[0] - 3, start.pos[2]];
    check("(setup) bob builds a low plinth (turned 90°, scaled 0.6×) with a pebble on it", (await bobReq("create", { id: "plinth", model: CRATE, components: { transform: { pos: [px, 0, pz], q: [0, Math.SQRT1_2, 0, Math.SQRT1_2], scale: [0.6, 0.6, 0.6] } } })).ok
      && (await bobReq("create", { id: "pebble", model: CRATE, components: { transform: { pos: [0.25, 1.9, 0.25], scale: [0.4, 0.4, 0.4] }, parent: { to: "plinth", order: "a0" } } })).ok);
    check("F0 the page has the pebble on the plinth", await waitFor(`import('/lib/world.js').then((m) => m.entities.get('pebble')?.userData?.mountedTo === 'plinth')`, 12000));
    // the rays below aim at the drawn models: a reserved plinth has nothing to hit, and a stand-in's box is swapped out mid-drag
    check("(setup) the plinth and the pebble are realized on my page", await allRealized(["plinth", "pebble"]), await hostsOf(["plinth", "pebble"]));
    await sleep(600);
    // the test's own ray, as build.js aims: the first thing under a screen point that isn't the pebble, if it's the
    // plinth's top (a face pointing up). P = the pebble's world position. press: a point ON the pebble whose ray, past
    // the pebble, meets the plinth's top (its middle may look past the plinth's far edge, to the ground)
    await evalJson(`Promise.all([import('/lib/core.js'), import('/lib/world.js')]).then(([c, w]) => { const T = c.THREE;
      const inside = (o, r) => { for (let q = o; q; q = q.parent) if (q === r) return true; return false; };
      globalThis.__geoF = (x, y) => { const peb = w.entities.get('pebble'), pl = w.entities.get('plinth'); const P = peb.getWorldPosition(new T.Vector3());
        const rc = new T.Raycaster(); rc.setFromCamera(new T.Vector2(x / innerWidth * 2 - 1, -(y / innerHeight) * 2 + 1), c.camera);
        const hs = rc.intersectObjects([...w.entities.values()].filter(Boolean), true);
        const h = hs.find((h) => !inside(h.object, peb)); const top = h && h.face && h.face.normal.clone().transformDirection(h.object.matrixWorld).y > 0.6 && inside(h.object, pl);
        return { P: P.toArray(), A: top ? h.point.toArray() : null, onPebble: !!hs[0] && inside(hs[0].object, peb) }; };
      // every other whole pixel (a MouseEvent's clientX is one; a 2 px grid) over the pebble's drawn box that qualifies as a press point;
      // the one nearest their middle, away from the edges where a sub-pixel would flip the hit
      globalThis.__pressF = () => { const peb = w.entities.get('pebble'); const b = new T.Box3().setFromObject(peb); const xs = [], ys = [];
        for (const cx of [b.min.x, b.max.x]) for (const cy of [b.min.y, b.max.y]) for (const cz of [b.min.z, b.max.z]) { const s = new T.Vector3(cx, cy, cz).project(c.camera); xs.push((s.x + 1) / 2 * innerWidth); ys.push((1 - s.y) / 2 * innerHeight); }
        const ok = []; for (let y = Math.ceil(Math.min(...ys)); y <= Math.max(...ys); y += 2) for (let x = Math.ceil(Math.min(...xs)); x <= Math.max(...xs); x += 2) { const g = __geoF(x, y); if (g.onPebble && g.A) ok.push({ xy: [x, y], g }); }
        if (!ok.length) return null; const mx = ok.reduce((a, o) => a + o.xy[0], 0) / ok.length, my = ok.reduce((a, o) => a + o.xy[1], 0) / ok.length;
        return ok.reduce((best, o) => (Math.hypot(o.xy[0] - mx, o.xy[1] - my) < Math.hypot(best.xy[0] - mx, best.xy[1] - my) ? o : best)); };
      return true; })`);
    const geo = (x: number, y: number) => evalJson(`__geoF(${x}, ${y})`);
    const findPress = () => evalJson(`__pressF()`);
    await settle();
    const pr = await findPress(); const at = pr?.xy ?? null; const press = pr?.g;
    // two pointer points over the plinth's top: past the drag's 4 px slop, then a small move on
    let m0: any = null, m1: any = null, A0: any = null, A1: any = null;
    for (const [dx, dy] of [[0, 6], [6, 0], [-6, 0], [0, -6], [5, 5], [-5, 5], [5, -5], [-5, -5]]) { if (!at || m0) break; const c = [at[0] + dx, at[1] + dy]; const a = (await geo(c[0], c[1])).A; if (a) { m0 = c; A0 = a; } }
    for (const [dx, dy] of [[10, 4], [-10, 4], [10, -4], [-10, -4], [4, 10], [-4, 10], [4, -10], [-4, -10]]) { if (!m0 || m1) break; const c = [m0[0] + dx, m0[1] + dy]; const a = (await geo(c[0], c[1])).A; if (a && Math.hypot(a[0] - A0[0], a[2] - A0[2]) > 0.03) { m1 = c; A1 = a; } }
    const fOk = !!at && !!A0 && !!A1;
    check("(setup) a press point on the pebble, and two pointer points over the plinth's top", fOk, { press, at, m0, m1, A0, A1, host: await hostsOf(["plinth", "pebble"]) });
    if (fOk) {
    await page(`(await import('/lib/edit/build.js')).setTool('move'); return true;`);
    await evalJson(`import('/lib/core.js').then((m) => (m.canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: ${at?.[0]}, clientY: ${at?.[1]} })), true))`);
    check("F1 a press on the pebble selects it", await waitFor(`import('/lib/scene-graph.js').then((m) => m.sceneSelected() === 'pebble')`));
    const move = (m: number[]) => evalJson(`(dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: ${m?.[0]}, clientY: ${m?.[1]} })), true)`);
    const frames = (n: number) => evalJson(`new Promise((r) => { let k = ${n}; const f = () => (--k ? requestAnimationFrame(f) : r(true)); requestAnimationFrame(f); })`);
    await move(m0); await waitFor(`globalThis.__buildDrag?.()?.armed === true`); await frames(2);   // armed, and a frame has applied it (not a fixed 400 ms)
    const p0 = (await geo(0, 0)).P;
    await move(m1);   // wait for the pebble's move, not a fixed time; a miss is F2's evidence
    const p1 = (await tryUntil("the pebble moved", async () => { const P = (await geo(0, 0)).P; return P && Math.hypot(P[0] - p0[0], P[2] - p0[2]) > 0.01 ? P : null; }, { ms: 5000 })) ?? (await geo(0, 0)).P;
    const d = (u: number[], v: number[]) => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
    const dp = d(p1, p0), da = A0 && A1 ? d(A1, A0) : null;
    check("F2 the pebble follows the pointer in the world's frame: its move = the pointer's on the plinth's top", !!da && Math.hypot(...d(dp, da)) < 0.02 && Math.hypot(...da) > 0.03, { dp, da, A0, A1, drag: await evalJson(`globalThis.__buildDrag?.()`) });
    check("F3 …and the drag doesn't jump when it starts: the pebble keeps its offset from the point under the pointer (the old ray found the pebble itself)", !!A0 && !!press && Math.hypot(...d(d(p0, A0), d(press.P, press.A))) < 0.02, { p0, A0, press });
    n0 = myActs().length; const preT = JSON.stringify(disk().entities[IDS.of("pebble")]?.c.transform);
    await evalJson(`(dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: ${m1?.[0]}, clientY: ${m1?.[1]} })), true)`);
    check("F4 release = ONE act: set the pebble's transform (local to the plinth), expecting where it was", await waitDisk(() => myActs().length === n0 + 1 && myActs().at(-1).e.verb === "set" && myActs().at(-1).e.body.args.id === IDS.of("pebble") && !!myActs().at(-1).e.body.args.expect), myActs().slice(n0).map((a) => a.e.body.args));
    const moved = await waitDisk(() => JSON.stringify(disk().entities[IDS.of("pebble")]?.c.transform) !== preT);   // the change entry, which lands after the request F4 saw
    const setT = disk().entities[IDS.of("pebble")]?.c.transform;   // the echo: the page's replica holds the authority's transform, then a frame draws it
    const echoed = await waitFor(`import('/lib/world.js').then((m) => JSON.stringify(m.componentMapOf('pebble')?.transform) === ${JSON.stringify(JSON.stringify(setT ?? null))})`); await frames(2);
    const pAfter = (await geo(0, 0)).P;
    check("F5 …and once the authority's echo is drawn, the pebble is where the drag left it", moved && echoed && Math.hypot(...d(pAfter, p1)) < 0.02, { moved, echoed, pAfter, p1 });
    // a mesh drag of a thing I locked asks too (the old client stopped it before the authority was asked)
    check("(setup) I lock the pebble", (await page(`return (await (await import('/lib/edit/writes.js')).lock('pebble', true)).ok;`)) === true);
    n0 = myActs().length;
    await settle();
    const g2 = (await findPress())?.xy ?? at;
    await evalJson(`import('/lib/core.js').then((m) => (m.canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: ${g2?.[0]}, clientY: ${g2?.[1]} })), true))`);
    await move([g2?.[0] + 10, g2?.[1] + 8]);
    await waitFor(`globalThis.__buildDrag?.()?.armed === true`); await frames(2);   // the drag has started, and moved the pebble, before the release
    await evalJson(`(dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: ${g2?.[0] + 10}, clientY: ${g2?.[1] + 8} })), true)`);
    check("F6 a mesh drag of my locked pebble asks 'Move anyway?'", await waitFor(`${dlgTitle} === 'This is locked. Move anyway?'`), await evalJson(dlgTitle));
    await dlgClick("Cancel");
    check("F7 ✕ Cancel puts it back, and nothing is written", await waitFor(`import('/lib/world.js').then((m) => { const p = m.entities.get('pebble').getWorldPosition(new (m.entities.get('pebble').position.constructor)()); return Math.hypot(p.x - ${pAfter[0]}, p.y - ${pAfter[1]}, p.z - ${pAfter[2]}) < 0.02; })`) && (await barrier()) && myActs().length === n0, myActs().slice(n0).map((a) => a.e.body.args)); } }
  await evalJson(`document.querySelector('#confirm-center .cc-no')?.click(), true`);   // a dialog a failed check left open would hold the keys

  // ---- I: the Inspector (R 10-04 … 10-17): the ENABLED box, then the name with its dim #handle; no id/lib/filter/parent rows; one Add Component pop-out ----
  const insp = `document.querySelector('[data-frame="inspector"]')`;
  await page(`(await import('/lib/scene-graph.js')).sceneSelect('pebble'); return true;`);
  await waitFor(`import('/lib/scene-graph.js').then((m) => m.sceneSelected() === 'pebble')`);
  await sleep(600);
  const labels = await evalJson(`[...${insp}.querySelectorAll('.sp-row .sp-label')].map((l) => l.textContent)`);
  // the first row is the ENABLED box (R 10-12), the second the name as a title (no label; R 10-10)
  const firstIsTitle = await evalJson(`(() => { const r = [...${insp}.querySelectorAll('.sp-row')]; return r[0]?.classList.contains('sp-enabled') && r[1]?.classList.contains('sp-title'); })()`);
  // no id row (R 10-17: an id can't be renamed; the label is the name)
  check("I1 the Inspector leads with the ENABLED box and the name (its title line); no id row", firstIsTitle && labels?.[0] === "" && labels?.[1] === "" && !labels?.includes("id"), { firstIsTitle, labels: labels?.slice(0, 3) });
  // R 10-17 20:30: the 'show id' button is gone; the name line carries the short #handle, dim, right after the name: the same
  // one the Hierarchy shows twins by and agents use (shared/entity-ref.js handleOf over every id but the world's)
  { const want = await evalJson(`Promise.all([import('/lib/state.js'), import('/shared/entity-ref.js')]).then(([s, t]) => '#' + t.handleOf('pebble', Object.keys(s.state.st.entities).filter((k) => k !== '@world')))`);
    const got = await evalJson(`(() => { const r = [...${insp}.querySelectorAll('.sp-row')]; const i = r.findIndex((x) => x.classList.contains('sp-title')); const h = r[i + 1]; return { cls: h?.className ?? null, text: h?.textContent?.trim() ?? null, title: h?.title ?? '', opacity: h ? getComputedStyle(h.querySelector('.sp-btn')).opacity : null }; })()`);
    const btns = await evalJson(`[...${insp}.querySelectorAll('.sp-btn')].map((b) => b.textContent.trim())`);
    check("I1b the name line shows the same #handle the Hierarchy and agents use, dim, right after the name; its tooltip says agents and the log use it and it can't be renamed; no 'show id' button", !!want && got?.text === want && /sp-handle/.test(got?.cls ?? "") && Number(got?.opacity) < 1 && /agents/.test(got?.title) && /log/.test(got?.title) && /renamed/.test(got?.title) && /copy/i.test(got?.title) && !btns?.some((t) => /^(show|hide|copy) id$/.test(t)), { want, got, btns }); }
  // R 10-10: parent moved to the Attributes tab ("I don't think we should show 'parent' here at all - this seems like a Hierarchy thing")
  check("I2 …no lib line (the Model card has it), no filter box; no Parent card (it lives in Attributes now)", !labels?.includes("lib") && !(await evalJson(`!!${insp}.querySelector('input[placeholder^="filter"]')`)) && !labels?.includes("parent") && !labels?.includes("children") && !labels?.includes("on"), labels);
  check("I3 …placed by names who made it (the authority's inspect, as an agent asks it)", await waitFor(`[...${insp}.querySelectorAll('.sp-row')].some((r) => r.querySelector('.sp-label')?.textContent === 'placed by' && r.textContent.includes('bob'))`), await evalJson(`[...${insp}.querySelectorAll('.sp-row')].map((r) => r.textContent).slice(0, 5)`));
  // R 10-17 20:34: no 'world' row; the distance rides the Transform card's title line, dim ("Transform · 12 m away"), and follows you
  { const tf = `[...${insp}.querySelectorAll('.sp-group')].find((b) => b.querySelector('.sp-group-name')?.textContent.startsWith('Transform'))`;
    const read = () => evalJson(`Promise.all([import('/lib/world.js'), import('/lib/player/controller.js')]).then(([w, c]) => { const o = w.entities.get('pebble'), b = ${tf}, s = b?.querySelector('.sp-group-sub');
      return { want: Math.round(o.getWorldPosition(new o.position.constructor()).distanceTo(c.myState.pos)), head: b ? { sub: s?.textContent ?? null, op: s ? getComputedStyle(s).opacity : null, tip: s?.title ?? '' } : null }; })`);
    let last: any = null;
    const { want, head } = (await tryUntil("the Transform card's distance agrees with mine", async () => { last = await read(); return last?.head?.sub === ` · ${last.want} m away` ? last : null; })) ?? last ?? {};
    check("I3b no 'world' row; the Transform card's title line carries the distance, dim ('Transform · N m away'), its world coordinates on hover", !labels?.includes("world") && head?.sub === ` · ${want} m away` && Number(head?.op) < 1 && /world at \(/.test(head?.tip), { want, head, labels }); }
  // R 10-17 20:36: "clicks go through" left the Inspector's header for Attributes, beside the selection layer
  { const attrLabels = await evalJson(`[...document.querySelector('[data-frame="attributes"]').querySelectorAll('.sp-row .sp-label')].map((l) => l.textContent)`);
    const at = attrLabels?.indexOf("clicks go through") ?? -1;
    check("I3c 'clicks go through' is not in the Inspector; Attributes has it, right after the selection layer", !labels?.includes("clicks go through") && at > 0 && attrLabels[at - 1] === "layer", { labels: labels?.slice(0, 6), attrLabels }); }
  check("I4 …rotation order is not in the Inspector's Transform; Attributes has the 'Rotation, as stored' group (panels.js puts the order row there)", await evalJson(`![...${insp}.querySelectorAll('.sp-row .sp-label')].some((l) => /order/i.test(l.textContent))
    && [...document.querySelector('[data-frame="attributes"]').querySelectorAll('.sp-group-name')].some((g) => /Rotation, as stored/.test(g.textContent))`),
    { labels, attrGroups: await evalJson(`[...document.querySelector('[data-frame="attributes"]').querySelectorAll('.sp-group-name')].map((g) => g.textContent)`) });
  check("I5 Add Component is ONE button", await evalJson(`[...${insp}.querySelectorAll('.sp-pop-btn')].length === 1 && ![...${insp}.querySelectorAll('.sp-btn')].some((b) => /^\\+ (Light|Pendulum|Spin)/.test(b.textContent))`), await evalJson(`[...${insp}.querySelectorAll('.sp-btn')].map((b) => b.textContent)`));
  await evalJson(`${insp}.querySelector('.sp-pop-btn').click(), true`);
  check("I6 …it opens a searchable list, focused", await waitFor(`document.activeElement?.classList.contains('sp-pop-search')`));
  await evalJson(`(() => { const i = document.querySelector('.sp-pop-search'); i.value = 'swi'; i.dispatchEvent(new Event('input')); return true; })()`);
  const swi = await evalJson(`[...document.querySelectorAll('.sp-pop-item')].map((b) => b.textContent)`);
  check("I7 …'swi' finds the swinging one (by its description)", swi?.length > 0 && swi.some((t) => /pendulum/i.test(t)), swi);
  await evalJson(`document.querySelector('.sp-pop-search').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true`);
  check("I8 …Esc closes it", await waitFor(`!document.querySelector('.sp-pop')`));
  // G on a thing that rides another: the handles come up (R: "g/e/r doesn't always bring up the controls")
  await page(`(await import('/lib/scene-graph.js')).sceneSelect('pebble'); (await import('/lib/edit/build.js')).setTool('select'); return true;`);
  await key("KeyG"); await sleep(400);
  check("I9 G on the pebble (it rides another thing) brings up the move handles", await evalJson(`__gizmo().attached === 'pebble' && __gizmo().mode === 'translate'`), await evalJson(`({ a: __gizmo().attached, m: __gizmo().mode })`));
  await key("KeyE"); await sleep(400);
  check("I10 …and E the rotate handles", await evalJson(`__gizmo().attached === 'pebble' && __gizmo().mode === 'rotate'`), await evalJson(`({ a: __gizmo().attached, m: __gizmo().mode })`));
  await page(`(await import('/lib/edit/build.js')).setTool('select'); return true;`);
  // the Transform card's padlock follows the lock (R: "a padlock next to Transform regardless of its lock status")
  const tfLock = `[...${insp}.querySelectorAll('.sp-group')].find((g) => /Transform/.test(g.textContent))?.querySelector('.sp-ico') != null`;
  await page(`await (await import('/lib/edit/writes.js')).lock('pebble', true); return true;`);
  check("I11 a locked thing's Transform card shows the padlock", await waitFor(tfLock), await evalJson(`[...${insp}.querySelectorAll('.sp-group')].map((g) => g.innerHTML.slice(0, 80))`));
  await page(`await (await import('/lib/edit/writes.js')).lock('pebble', false); return true;`);
  check("I12 …and unlocking takes it away", await waitFor(`!(${tfLock})`), await evalJson(`[...${insp}.querySelectorAll('.sp-group')].map((g) => g.innerHTML.slice(0, 80))`));

  // three-axis scale (R 10-04): the wire always had [x,y,z]; the page now edits, draws and keeps it
  const sLabels = await evalJson(`[...${insp}.querySelectorAll('.sp-row .sp-label')].map((l) => l.textContent).filter((t) => /scale/.test(t))`);
  check("I13 the Transform shows scale x / y / z", JSON.stringify(sLabels) === JSON.stringify(["scale x", "scale y", "scale z"]), sLabels);
  const nSx = myActs().length, sc0 = disk().entities[IDS.of("pebble")]?.c.transform.scale ?? [1, 1, 1]; await page(`(await import('/lib/edit/inspect.js')).commitEdit('pebble', 'pos.sx', 2); return true;`);
  check("I14 …editing scale x writes [2, y, z] to the log (one act)", await waitDisk(() => { const sc = disk().entities[IDS.of("pebble")]?.c.transform.scale; return myActs().length === nSx + 1 && sc && sc[0] === 2 && sc[1] === sc0[1] && sc[2] === sc0[2]; }), { t: disk().entities[IDS.of("pebble")]?.c.transform, acts: myActs().slice(nSx).map((a) => a.e.verb) });
  check("I15 …and the page draws it stretched, not uniform", await waitFor(`import('/lib/world.js').then((m) => { const s = m.entities.get('pebble').scale; return Math.abs(s.x - 2) < 1e-6 && Math.abs(s.y - 0.4) < 1e-6 && s.y === s.z; })`), await evalJson(`import('/lib/world.js').then((m) => m.entities.get('pebble').scale.toArray())`));

  // R 10-04: a reload made in build mode came back with the edit frames floating, squashed, outside build mode. An edit
  // frame whose saved state says "shown" (saved while docked) must still start hidden; build mode alone opens it.
  const reborn = await page(`localStorage.setItem('ew-frame-zz-edit', JSON.stringify({ x: 60, y: 60, w: 300, h: 12, hidden: false }));
    localStorage.setItem('ew-frame-zz-plain', JSON.stringify({ x: 60, y: 60, w: 300, h: 200, hidden: false }));
    const F = await import('/lib/ui/windows.js');
    const e = F.makeFrame('zz-edit', { title: 'zz', className: 'edit' }), p = F.makeFrame('zz-plain', { title: 'zz' });
    const r = { edit: e.visible, plain: p.visible }; e.el.remove(); p.el.remove(); return JSON.stringify(r);`);
  check("R1 an edit frame saved 'shown' starts hidden after a reload (a plain frame keeps its saved state)", reborn === JSON.stringify({ edit: false, plain: true }), reborn);

  // the World row: 'World' then its name (the protocol keeps it on @world.about), no '@world' text (W1, below)
  const wrow = await evalJson(`document.querySelector('[data-frame="hierarchy"] .sp-item')?.textContent ?? null`);
  check("W1 the Hierarchy's World row reads WORLD then its name (one line, 38b82c6a), not '(@world)'", /^World\s*client check/.test(wrow ?? "") && !wrow.includes("@world"), wrow);


  // transform space (R 10-04: "gimbal/object/world rotations... a way to switch between them")
  await page(`(await import('/lib/scene-graph.js')).sceneSelect('pebble'); const B = await import('/lib/edit/build.js'); B.setSpace('rotate', 'world'); B.setTool('select'); return true;`);
  await key("KeyE"); await sleep(300);
  const sp0 = await evalJson(`({ s: __gizmo().controls?.space, a: __gizmo().attached })`);
  await key("KeyE"); await sleep(400);
  const sp1 = await evalJson(`import('/lib/edit/build.js').then((B) => ({ tool: B.getTool(), space: B.getSpace('rotate'), gizmo: __gizmo().controls?.space }))`);
  check("T1 E then E again: rotate switches to the thing's own axes, and the gizmo follows", sp0?.s === "world" && sp1?.tool === "rotate" && sp1?.space === "object" && sp1?.gizmo === "local", { sp0, sp1 });
  await key("KeyE"); await sleep(400);
  check("T2 …and E once more goes back to world axes", await evalJson(`import('/lib/edit/build.js').then((B) => B.getSpace('rotate') === 'world' && __gizmo().controls?.space === 'world')`));
  await evalJson(`(document.querySelector('.edit-tool[data-tool="move"]')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })), true)`);
  const menuRows = await evalJson(`[...document.querySelectorAll('.edit-space-pop .edit-menu-item')].map((r) => r.textContent)`);
  check("T3 right-click on the move tool lists its spaces", JSON.stringify(menuRows) === JSON.stringify(["● world axes", "○ object axes"]), menuRows);
  await evalJson(`[...document.querySelectorAll('.edit-space-pop .edit-menu-item')].find((r) => /object/.test(r.textContent))?.click(), true`);
  check("T4 …picking 'object axes' arms move in the thing's own axes", await waitFor(`import('/lib/edit/build.js').then((B) => B.getTool() === 'move' && B.getSpace('move') === 'object' && __gizmo().controls?.space === 'local')`), await evalJson(`import('/lib/edit/build.js').then((B) => ({ t: B.getTool(), s: B.getSpace('move'), g: __gizmo().controls?.space }))`));
  await page(`const B = await import('/lib/edit/build.js'); B.setSpace('move', 'world'); B.setSpace('rotate', 'world'); B.setTool('select'); return true;`);

  // the pivot (research 52): handles sit at the pivot, and a turn goes ABOUT it (the thing swings round, not in place)
  check("(setup) a crate 'pv' with its pivot 1 m along its own x", (await bobReq("create", { id: "pv", model: CRATE, components: { transform: { pos: [10, 0, 10], q: [0, 0, 0, 1], scale: [1, 1, 1] }, pivot: { pos: [1, 0, 0] } } })).ok);
  await waitFor(`import('/lib/world.js').then((m) => !!m.entities.get('pv') && !!m.componentMapOf('pv')?.pivot)`, 12000);
  await page(`(await import('/lib/scene-graph.js')).sceneSelect('pv'); (await import('/lib/edit/build.js')).setTool('rotate'); return true;`);
  check("PV1 the rotate handles sit at the pivot (11, 0, 10), not the origin", await waitFor(`(() => { const g = __gizmo(); return g.attached === 'pv' && Math.abs(g.proxyPos[0] - 11) < 1e-6 && Math.abs(g.proxyPos[2] - 10) < 1e-6; })()`), await evalJson(`__gizmo().proxyPos`));
  const nPv = myActs().length;
  await evalJson(`(() => { const c = __gizmo().controls; c.dispatchEvent({ type: 'dragging-changed', value: true });
    c.object.quaternion.setFromAxisAngle({ x: 0, y: 1, z: 0, isVector3: true, clone() { return this; } }, Math.PI / 2); c.object.updateMatrixWorld(true);
    c.dispatchEvent({ type: 'objectChange' }); c.dispatchEvent({ type: 'dragging-changed', value: false }); return true; })()`);
  check("PV2 a quarter turn about the pivot is ONE act", await waitDisk(() => myActs().length === nPv + 1), myActs().slice(nPv).map((a) => a.e.verb));
  await waitDisk(() => { const p = disk().entities[IDS.of("pv")]?.c.transform?.pos; return !!p && (Math.abs(p[0] - 10) > 1e-3 || Math.abs(p[2] - 10) > 1e-3); });   // the request entry lands before the change (as D)
  const pvT = disk().entities[IDS.of("pv")]?.c.transform;
  check("PV3 …the crate swung round the pivot: its origin went from (10, 0, 10) to (11, 0, 11)", pvT && Math.abs(pvT.pos[0] - 11) < 1e-3 && Math.abs(pvT.pos[2] - 11) < 1e-3, pvT);
  check("PV4 …and the pivot itself stayed where it was (11, 0, 10)", await waitFor(`(() => { const g = __gizmo(); return Math.abs(g.proxyPos[0] - 11) < 1e-3 && Math.abs(g.proxyPos[2] - 10) < 1e-3; })()`), await evalJson(`__gizmo().proxyPos`));
  await page(`(await import('/lib/edit/build.js')).setTool('select'); return true;`);

  // the pivot tool (P): drag the pivot itself; it snaps to the model's centre; the thing never moves
  check("(setup) a crate 'pt' with no pivot", (await bobReq("create", { id: "pt", model: CRATE, components: { transform: { pos: [14, 0, 10], q: [0, 0, 0, 1], scale: [1, 1, 1] } } })).ok);
  await waitFor(`import('/lib/world.js').then((m) => !!m.entities.get('pt'))`, 12000);
  await page(`(await import('/lib/scene-graph.js')).sceneSelect('pt'); (await import('/lib/edit/build.js')).setTool('select'); return true;`);
  await key("KeyP"); await sleep(400);
  check("PT0 in build mode P is the pivot tool's alone: photo mode stays off (main's P has a guard there, as H and R do)", (await evalJson(`import('/lib/player/controller.js').then((c) => c.photoMode)`)) === false);
  check("PT1 P arms the pivot tool: the handles sit at its origin (no pivot yet)", await waitFor(`import('/lib/edit/build.js').then((B) => { const g = __gizmo(); return B.getTool() === 'pivot' && g.attached === 'pt' && Math.abs(g.proxyPos[0] - 14) < 1e-6 && Math.abs(g.proxyPos[2] - 10) < 1e-6; })`), await evalJson(`({ g: __gizmo().proxyPos, a: __gizmo().attached })`));
  const ptBefore = JSON.stringify(disk().entities[IDS.of("pt")].c.transform);
  const nPt = myActs().length;
  const centre = await page(`const W = await import('/lib/world.js'); const M = await import('/lib/realize/models.js'); const S = await import('/lib/state.js');
    const box = M.boxOf('pt'); const mid = [0, 1, 2].map((i) => (box[0][i] + box[1][i]) / 2);
    const o = W.entities.get('pt'); o.updateWorldMatrix(true, false); const c = __gizmo().controls; c.dispatchEvent({ type: 'dragging-changed', value: true });
    c.object.position.set(mid[0] + 0.05, mid[1] + 0.03, mid[2]).applyMatrix4(o.matrixWorld); c.object.updateMatrixWorld(true);
    c.dispatchEvent({ type: 'objectChange' }); c.dispatchEvent({ type: 'dragging-changed', value: false }); return JSON.stringify(mid.map((v) => Math.round(v * 1e4) / 1e4));`);
  // since the object root (shared/protocol/objects.js originPlan): the P tool moves the crate's origin; its model becomes a part
  const ptNow = () => disk().entities[IDS.of("pt")]?.c, ptBody = () => Object.entries(disk().entities).find(([, e]: any) => e.c.parent?.to === IDS.of("pt") && e.c["object-root"] === undefined) as any;
  const wantAt = JSON.parse(ptBefore).pos.map((v: number, i: number) => Math.round((v + JSON.parse(centre)[i]) * 1e4) / 1e4);
  check("PT2 releasing near the middle snaps the origin to the model's centre (to the millimetre the log keeps): ONE act, the model now a part", await waitDisk(() => myActs().length === nPt + 1 && ptNow()?.transform?.pos.every((v: number, i: number) => Math.abs(v - wantAt[i]) < 0.0006) && !ptNow()?.model && !!ptBody()?.[1].c.model),
    { centre, wantAt, t: ptNow()?.transform, body: ptBody()?.[1].c, acts: myActs().slice(nPt).map((a) => a.e.body?.args) });
  const drawnAt = () => { const b = ptBody()?.[1].c.transform.pos, o = ptNow()?.transform.pos; return b && o ? o.map((v: number, i: number) => Math.round((v + b[i]) * 1e4) / 1e4) : null; };
  check("PT3 …and the crate itself did not move: its model stands where it stood", JSON.stringify(drawnAt()) === JSON.stringify(JSON.parse(ptBefore).pos.map((v: number) => Math.round(v * 1e4) / 1e4)), [ptBefore, drawnAt()]);
  await page(`(await import('/lib/edit/build.js')).setTool('select'); return true;`);

  // ---- MS: the multi-selection Inspector and the Hierarchy's Ctrl / Shift clicks (R, gym 10-17 20:39-20:44) ----
  {
    const rowEl = (id: string) => `[...${hier}.querySelectorAll('.sp-tree-row')].find((r) => r.dataset.id === ${JSON.stringify(id)})`;
    const clickRow = (id: string, mods: any = {}) => evalJson(`(() => { const m = ${rowEl(id)}?.querySelector('.sp-item-main'); if (!m) return false; m.dispatchEvent(new MouseEvent('click', { bubbles: true, ${Object.entries(mods).map(([k, v]) => `${k}: ${v}`).join(", ")} })); return true; })()`);
    const selNow = () => evalJson(`import('/lib/edit/panels.js').then((m) => m.selection())`);
    const activeNow = () => evalJson(`import('/lib/edit/selection.js').then((m) => m.primary())`);
    const rowsNow = () => evalJson(`(async () => { const W = await import('/lib/world.js'); return __editPanels().rows.filter((id) => !!W.entities.get(id)); })()`);
    const same = (a: any, b: any) => JSON.stringify(a) === JSON.stringify(b), sameSet = (a: any, b: any) => !!a && !!b && same([...a].sort(), [...b].sort());   // (the active one is first in a selection)
    // a Hierarchy or Inspector change paints on the next frame (panels.js repaintAll): `fresh` clears the probe hook's trace
    // before a gesture, `painted` waits for a paint after the LAST ask: the gesture's own (its click asks synchronously, before
    // painted() polls), or a later one whose frame paints the gesture's state too. An earlier frame can't satisfy it, and an
    // ask that joins a queued frame is painted by that frame. A two-click gesture waits after each click. Instead of a
    // fixed sleep; a paint that never comes is named in the (MS setup) row below
    const fresh = () => evalJson(`(globalThis.__panelTrace = [], true)`);
    const unpainted: string[] = [];
    const painted = async (what: string) => (await waitFor(`((t) => { const i = t.findLastIndex((x) => x[0] === 'ask'); return i >= 0 && t.slice(i).some((x) => x[0] === 'paint'); })(globalThis.__panelTrace ?? [])`)) || (unpainted.push(what), false);
    // four labelled crates at the root, and a fifth riding the second (a branch to fold)
    let made = true; const ms = ["msa", "msb", "msc", "msd"];
    for (const [i, n] of ms.entries()) made = (await bobReq("create", { id: n, model: CRATE, components: { transform: { pos: [20 + i * 2.5, 0, -6 + i * 0.5] }, label: `ms ${n.slice(2)}` } })).ok && made;
    made = (await bobReq("create", { id: "mse", model: CRATE, components: { transform: { pos: [0, 1, 0], scale: [0.3, 0.3, 0.3] }, parent: { to: "msb", order: "a0" }, label: "ms e" } })).ok && made;
    const selBefore = await evalJson(`import('/lib/scene-graph.js').then((m) => m.sceneSelected())`);   // put back after: the blocks below read the selected thing
    check("(setup) bob builds four labelled crates and a fifth on the second", made && await waitFor(`import('/lib/world.js').then((m) => ['msa', 'msb', 'msc', 'msd', 'mse'].every((n) => !!m.entities.get(n)))`, 12000));
    await fresh(); await page(`(await import('/lib/scene-graph.js')).sceneDeselect(); return true;`); await painted("deselect");
    const MS = await evalJson(`['msa', 'msb', 'msc', 'msd']`);   // their minted ids (the page reads the quoted names as ids)
    const rows = await rowsNow();
    const mine = (rows ?? []).filter((id: string) => MS?.includes(id));
    const [A, B, , D] = mine;
    // the names a person sees for A and B: their Hierarchy rows; the handle: shared/entity-ref.js over every id but @world
    const shown = await evalJson(`Promise.all([import('/lib/state.js'), import('/shared/entity-ref.js')]).then(([s, t]) => { const all = Object.keys(s.state.st.entities).filter((k) => k !== '@world');
      return Object.fromEntries([${JSON.stringify(A)}, ${JSON.stringify(B)}].map((id) => [id, { name: ${rowEl("__ID__").replace('"__ID__"', "id")}?.querySelector('.sp-item-label')?.textContent ?? null, handle: '#' + t.handleOf(id, all) }])); })`);
    await fresh(); await clickRow(A); await painted("click A");
    check("MS1 a plain click on a Hierarchy row selects that one", same(await selNow(), [A]), await selNow());
    await fresh(); await clickRow(B, { ctrlKey: true }); await painted("Ctrl-click B");
    check("MS2 Ctrl-click adds a row: two selected, the one clicked last is active", same(await selNow(), [B, A]) && (await activeNow()) === B, { sel: await selNow(), active: await activeNow() });
    const head = await evalJson(`(() => { const r = [...${insp}.querySelectorAll('.sp-row')]; const t = r.findIndex((x) => x.classList.contains('sp-title')); const h = r[t + 1], m = r[t + 2];
      return { title: r[t]?.textContent?.trim() ?? null, handle: h?.classList.contains('sp-handle') ? h.textContent.trim() : null, more: m?.classList.contains('sp-more') ? m.textContent.trim() : null, tip: m?.title ?? '',
        line: !!m && !!h && [h, m].every((x) => Math.abs(x.getBoundingClientRect().top - r[t].getBoundingClientRect().top) < 4) && m.getBoundingClientRect().right <= r[t].parentElement.getBoundingClientRect().right + 1,
        top: r.slice(0, Math.max(t + 4, 3)).map((x) => x.textContent + ' ' + (x.classList.contains('sp-handle') ? '' : x.title ?? '')).join(' | ') }; })()`);   // the #handle's own tooltip is the single Inspector's: it names the full id to copy
    check("MS3 the multi Inspector's top line is the ACTIVE thing's name line: '<name> #<handle> + 1 more' on one line (the single Inspector's and the Hierarchy's handle)",
      head?.title === shown?.[B]?.name && head?.handle === shown?.[B]?.handle && head?.more === "+ 1 more" && head?.line, { head, shown });
    check("MS4 …hovering '+ 1 more' names the others (never a raw id), and no raw id is anywhere in the header",
      head?.tip?.includes(shown?.[A]?.name) && !head?.top?.includes(A) && !head?.top?.includes(B), { head, A, B });
    check("MS5 …and says edits apply to all in one undo, and Ctrl-click deselects", await evalJson(`[...${insp}.querySelectorAll('[title]')].some((e) => /Edits apply to all in one undo/.test(e.title) && /(Ctrl|⌘)-click to deselect/.test(e.title))`), await evalJson(`${insp}.textContent.slice(0, 400)`));
    // differing values: Unity's '—' in the field, never a '≠' on the label
    const chans = await evalJson(`(async () => { const W = await import('/lib/world.js'); const a = W.entities.get(${JSON.stringify(A)}).position, b = W.entities.get(${JSON.stringify(B)}).position;
      const x = [...${insp}.querySelectorAll('.sp-row')].find((r) => r.dataset.axis === 'x');   // the first x channel: translate x
      const lab = x?.querySelector('.sp-label')?.textContent ?? null;
      return { lab, differ: Math.abs(a.x - b.x) > 1e-6, xval: x?.querySelector('input')?.value ?? null, neq: [...${insp}.querySelectorAll('.sp-label')].some((l) => l.textContent.includes('≠')) }; })()`);
    check("MS6 a channel that differs across the selection shows '—' in its field; no label carries '≠'", chans?.differ && /translate x/.test(chans?.lab ?? "") && chans?.xval === "—" && !chans?.neq, chans);
    await fresh(); await clickRow(B, { ctrlKey: true }); await painted("Ctrl-click B again");
    check("MS7 Ctrl-click on a selected row drops it", same(await selNow(), [A]), await selNow());
    await fresh(); await clickRow(A); await painted("click A (MS8)"); await fresh(); await clickRow(D, { shiftKey: true }); await painted("Shift-click D");
    const now = (await rowsNow()) ?? []; const want4 = now.slice(now.indexOf(A), now.indexOf(D) + 1);
    check("MS8 Shift-click selects the RANGE from the last row clicked to this one, in displayed order; the one clicked is active", sameSet(await selNow(), want4) && (await activeNow()) === D, { sel: await selNow(), want4, active: await activeNow() });
    await fresh(); await clickRow(B, { shiftKey: true }); await painted("Shift-click B");
    check("MS9 …a second Shift-click re-ranges from the same anchor (the run shrinks to A..B)", same(await selNow(), [B, A]), await selNow());
    // a folded branch: its children are not displayed, so a range across it leaves them out
    const fold = await evalJson(`'msb'`);
    {
      const kids = await evalJson(`(async () => { const s = await import('/lib/state.js'); return Object.keys(s.state.st.entities).filter((k) => s.state.st.entities[k]?.parent?.to === ${JSON.stringify(fold)}); })()`);
      await fresh(); await evalJson(`(__editPanels().hierDo('open', ${JSON.stringify(fold)}), true)`); await painted("fold");
      const shut = await rowsNow();
      await fresh(); await clickRow(shut[0]); await painted("click the first row (MS10)"); await fresh(); await clickRow(shut.at(-1), { shiftKey: true }); await painted("Shift-click the last row (MS10)");   // every displayed row: across the fold
      const s = await selNow();
      check("MS10 a range across a folded branch leaves its hidden children out (only rows as displayed)", sameSet(s, shut) && shut.indexOf(fold) >= 0 && shut.indexOf(fold) < shut.length - 1 && kids?.length > 0 && !kids.some((k: string) => s?.includes(k)), { fold, kids, s, shut });
      await fresh(); await evalJson(`(__editPanels().hierDo('open', ${JSON.stringify(fold)}), true)`); await painted("unfold");
    }
    // the filter: a range covers only the rows it shows
    await fresh(); await evalJson(`(__editPanels().hierDo('filter', 'ms '), true)`); await painted("filter");
    const fl = await rowsNow();
    await fresh(); await clickRow(fl[0]); await painted("click the first row (MS11)"); await fresh(); await clickRow(fl.at(-1), { shiftKey: true }); await painted("Shift-click the last row (MS11)");
    const fs2 = await selNow();
    const allRows = (await evalJson(`(async () => { const s = await import('/lib/state.js'); return Object.keys(s.state.st.entities).filter((k) => k !== '@world'); })()`)) ?? [];
    check("MS11 under a filter, a range covers only the rows it shows", fl?.length >= 4 && sameSet(fs2, fl) && allRows.length > fl.length && MS.every((id: string) => fl.includes(id)), { fl, fs2 });
    await fresh(); await evalJson(`(__editPanels().hierDo('filter', ''), true)`); await painted("clear the filter");
    const tip = await evalJson(`${rowEl(A)}?.querySelector('.sp-item-main')?.title ?? ''`);
    check("MS12 a row's tooltip says Ctrl/⌘-click adds or drops one and Shift-click selects the run", /(?:Ctrl|⌘)/.test(tip) && /Shift-click selects/.test(tip), tip);
    await fresh(); await page(`const s = await import('/lib/scene-graph.js'); ${selBefore ? `s.sceneSelect(${JSON.stringify(selBefore)})` : "s.sceneDeselect()"}; return true;`); await painted("put the selection back");
    check("(MS setup) every gesture above was painted before its row read the panels", unpainted.length === 0, unpainted);
  }

  // ---- MIC: the ∃ line's mic and ear glyphs in build mode read the brand when live and the attention gold when hot (R, gym 10-17 20:44) ----
  const micInks = `(async () => { const M = await import('/lib/audio/mic-toggle.js'); const b = document.getElementById('micbtn'); const root = getComputedStyle(document.documentElement);
      const st = (svg) => (/stroke="([^"]+)"/.exec(svg ?? '') ?? [])[1] ?? null;
      return { brand: root.getPropertyValue('--brand').trim(), attn: root.getPropertyValue('--attn').trim(), btn: !!b, edit: document.body.classList.contains('edit-workspace'),
        on: st(M.micGlyphFor?.(true, false)), hot: st(M.micGlyphFor?.(true, true)), hotSvg: M.micGlyphFor?.(true, true) ?? '', off: st(M.micGlyphFor?.(false, false)), ear: st(M.earGlyphFor?.(true)), earOff: st(M.earGlyphFor?.(false)) }; })()`;
  { const inks = await evalJson(micInks);
    check("MIC1 in build mode the live mic and ear glyphs are the brand teal (var(--brand)), not the bar's grey", inks?.edit && inks?.btn && inks?.on === inks?.brand && inks?.ear === inks?.brand && inks?.off !== inks?.brand && inks?.earOff !== inks?.brand, inks);
    check("MIC2 …and the mic picking up sound is the attention gold (var(--attn)), glowing, its capsule filled in the same gold", inks?.hot === inks?.attn && inks.hotSvg.includes(`drop-shadow(0 0 5px ${inks?.attn})`) && inks.hotSvg.includes(`fill="${inks?.attn}"`) && !/rgba\(/.test(inks.hotSvg), inks);
  }
  // 👁 Hidden in MY view (R 10-04: "Hidden" is the local one; research 51): never logged, and you can't lose track of it
  const eyeOf = (id: string) => `[...${hier}.querySelectorAll('.sp-tree-row')].find((r) => r.dataset.id === ${JSON.stringify(id)})?.querySelector('.sp-eye')`;
  const nEye = entries().length;
  // the Inspector has painted the selected thing: its name line's #handle is the selection's (panels.js idHandle). A
  // selection change paints on the next frame (repaintAll), so a row that reads the Inspector waits for this first.
  // For ONE selected thing with a name line (its schema has the name field): a multi-selection shows its active thing,
  // and nothing, @world or a thing whose schema has no name field shows no handle, so this would wait out its deadline there
  const inspectorShows = () => waitFor(`Promise.all([import('/lib/scene-graph.js'), import('/lib/state.js'), import('/shared/entity-ref.js')]).then(([g, s, t]) => { const id = g.sceneSelected();
    return !!id && document.querySelector('[data-frame="inspector"] .sp-handle')?.textContent.trim() === '#' + t.handleOf(id, Object.keys(s.state.st.entities).filter((k) => k !== '@world')); })`);
  // where pt's box centre lands on screen, and a press there through the viewport's own pick (build.js mousedown → pickHit)
  await page(`(await import('/lib/scene-graph.js')).sceneSelect('pt'); (await import('/lib/base.js')).bus.emit('edit-find', 'pt'); return true;`);   // F: frame it
  // one sample per rendered frame: two equal samples are then two frames apart, so the framing camera has stopped (two reads
  // within one frame would agree while the camera still moves)
  const ptAtNow = () => evalJson(`Promise.all([import('/lib/world.js'), import('three'), import('/lib/core.js'), new Promise((r) => requestAnimationFrame(r))]).then(([w, T, c]) => { const o = w.entities.get('pt'); o.updateWorldMatrix(true, true);
    const p = new T.Box3().setFromObject(o).getCenter(new T.Vector3()).project(c.camera); return p.z < 1 && Math.abs(p.x) < 0.9 && Math.abs(p.y) < 0.9 ? [Math.round((p.x + 1) / 2 * innerWidth), Math.round((1 - p.y) / 2 * innerHeight)] : null; })`);
  let ptAt: any = null; const still = await tryUntil("pt framed and still", async () => { const a = await ptAtNow(); const same = !!a && JSON.stringify(a) === JSON.stringify(ptAt); ptAt = a; return same || undefined; }, { ms: 8000 });
  check("(E setup) F frames pt, and its screen point holds still across a rendered frame (E5 and E6 press there)", !!still && !!ptAt, ptAt);
  const pressAt = (xy: number[] | null) => evalJson(`import('/lib/core.js').then((m) => { const o = { bubbles: true, button: 0, clientX: ${xy?.[0]}, clientY: ${xy?.[1]} };
    m.canvas.dispatchEvent(new MouseEvent('mousedown', o)); dispatchEvent(new MouseEvent('mouseup', o)); return true; })`);
  const selected = () => evalJson(`import('/lib/scene-graph.js').then((m) => m.sceneSelected())`);
  await evalJson(`(${eyeOf("pt")}?.click(), true)`);
  check("E1 the row's eye hides it in my view (not drawn here)", await waitFor(`import('/lib/world.js').then((m) => m.entities.get('pt')?.visible === false)`), await evalJson(`import('/lib/world.js').then((m) => m.entities.get('pt')?.visible)`));
  await sleep(500);
  check("E2 …and writes NOTHING to the world (a view filter, never logged)", entries().length === nEye && !disk().entities[IDS.of("pt")].c.hidden, entries().length - nEye);
  { await page(`(await import('/lib/scene-graph.js')).sceneDeselect(); return true;`); await pressAt(ptAt);
    check("E5 a viewport click where the hidden thing stands doesn't select it (hidden in my view is not clicked: build.js pickHit)", !!ptAt && (await selected()) !== IDS.of("pt"), { ptAt, selected: await selected() }); }
  check("E3 …the Hierarchy says so: '1 hidden in your view · show all'", await waitFor(`[...${hier}.querySelectorAll('.sp-btn')].some((b) => /1 hidden in your view/.test(b.textContent))`), await evalJson(`[...${hier}.querySelectorAll('.sp-btn')].map((b) => b.textContent)`));
  await evalJson(`[...${hier}.querySelectorAll('.sp-btn')].find((b) => /hidden in your view/.test(b.textContent))?.click(), true`);
  check("E4 …and 'show all' brings it back", await waitFor(`import('/lib/world.js').then((m) => m.entities.get('pt')?.visible === true)`));
  { await page(`(await import('/lib/scene-graph.js')).sceneDeselect(); return true;`); await pressAt(ptAt);
    check("E6 …and the same click, once it is shown again, selects it (E5's control: the point is on it)", (await selected()) === IDS.of("pt"), { ptAt, selected: await selected() }); }
  // E5 and E6 leave the page ready for SF: pt selected (it has number rows) and the Inspector painted with it. E6's click
  // selects pt, and the Inspector paints that on the next frame; SF3 reads its number rows (macOS CI, #398: SF3 [] after a
  // 482 ms frame). The dials SF1/SF2 read are the frame's own and need no paint
  await page(`(await import('/lib/scene-graph.js')).sceneSelect('pt'); return true;`);
  check("(SF setup) the Inspector shows pt, painted, before SF reads it", await inspectorShows(), await selected());

  // scrub feel (R 10-04: Maya's Channel Box speed + hyperbolic icons) and findable modifiers ("SOOOO much hidden knowledge")
  const feel0 = await evalJson(`[...document.querySelectorAll('[data-frame="inspector"] .sp-scrubfeel')].map((b) => b.textContent)`);
  check("SF1 the Inspector header has the scrub-feel dials: speed and accelerating (default medium, accelerating)", JSON.stringify(feel0) === JSON.stringify(["med", "accel"]), feel0);
  await evalJson(`(document.querySelector('[data-frame="inspector"] .sp-scrub-speed').click(), true)`);
  check("SF2 …clicking speed steps it (medium → fast), and it's remembered per viewer", await evalJson(`document.querySelector('[data-frame="inspector"] .sp-scrub-speed').textContent === 'fast' && JSON.parse(localStorage.getItem('ew-scrub-feel')).speed === 'fast'`));
  await evalJson(`(() => { const b = document.querySelector('[data-frame="inspector"] .sp-scrub-speed'); b.click(); b.click(); return true; })()`);
  const tips = await evalJson(`[...document.querySelectorAll('[data-frame="inspector"] .sp-f-num')].filter((r) => !r.classList.contains('disabled')).map((r) => r.title)`);
  check("SF3 every editable number says its modifiers in its tooltip (Shift finer · Ctrl/⌘ whole numbers)", tips?.length > 0 && tips.every((t) => /Shift finer/.test(t) && /(?:Ctrl|⌘) whole numbers/.test(t)), tips?.slice(0, 2));
  const travel = await page(`const P = await import('/lib/edit/field-panels.js'); const a = P.scrubTravel(300); P.setScrubFeel({ accel: false }); const l = P.scrubTravel(300); P.setScrubFeel({ accel: true }); return JSON.stringify([a, l]);`);
  check("SF4 accelerating travels further than linear on a long drag (300 px)", JSON.parse(travel)[0] > JSON.parse(travel)[1] * 2, travel);

  // keyhints (R 10-04): before = tooltip, during = the status line at the bottom
  const moveTip = await evalJson(`document.querySelector('.edit-tool[data-tool="move"]')?.title ?? ''`);
  check("KH1 the move tool's tooltip says the gizmo's hidden key (hold Ctrl/⌘ to snap) and the tool letters", /hold (?:Ctrl|⌘) to snap/.test(moveTip) && /P pivot/.test(moveTip), moveTip);
  await page(`(await import('/lib/scene-graph.js')).sceneSelect('pebble'); return true;`);
  check("KH (setup) the Inspector shows the pebble, painted, before KH2 scrubs its first number row", await inspectorShows(), await selected());
  const nK = myActs().length;
  await evalJson(`(() => { const n = [...document.querySelectorAll('[data-frame="inspector"] .sp-f-num .sp-num')].find((x) => !x.disabled); const r = n.getBoundingClientRect();
    n.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 7, clientX: r.left + 5, clientY: r.top + 5 }));
    n.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 7, clientX: r.left + 30, clientY: r.top + 5 })); return true; })()`);
  const during = await evalJson(`document.getElementById('hintbar')?.textContent ?? ''`);
  check("KH2 while scrubbing, the status line says the keys (Shift finer · Ctrl/⌘ whole numbers)", /Shift finer/.test(during) && /(?:Ctrl|⌘) whole numbers/.test(during), during);
  await evalJson(`(() => { const n = [...document.querySelectorAll('[data-frame="inspector"] .sp-f-num .sp-num')].find((x) => !x.disabled); n.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 7 })); return true; })()`);
  await sleep(300);
  check("KH3 …and gives the bar back when the drag ends", await evalJson(`!/Shift finer/.test(document.getElementById('hintbar')?.textContent ?? '') || document.getElementById('hintbar').classList.contains('gone')`), await evalJson(`document.getElementById('hintbar')?.textContent`));
  // the scrub's release commits a set; wait for it here, or on a slow host it lands after CD1 has counted the log and CD1
  // sees it as its own extra act
  check("KH (setup) the scrub's release is on the record before the next case counts", await waitDisk(() => myActs().slice(nK).some((a) => a.e.verb === "set" && a.e.body?.args?.id === IDS.of("pebble"))),
    myActs().slice(nK).map((a) => [a.e.verb, a.e.body?.args?.id]));

  // Ctrl+D duplicates (R 10-04: "isn't it usually ctrl+d?"), the held D never strafes, and copy #2 nudges toward blueprints
  await page(`(await import('/lib/scene-graph.js')).sceneSelect('pt'); return true;`); await sleep(300);
  const nD = myActs().length;
  const me0 = await evalJson(`import('/lib/player/controller.js').then((m) => [m.myState.pos.x, m.myState.pos.y, m.myState.pos.z])`);
  await evalJson(`(dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyD', key: 'd', ctrlKey: true, bubbles: true, cancelable: true })), true)`);
  await sleep(400);
  const heldD = await evalJson(`import('/lib/player/input.js').then((m) => m.keys.has('KeyD'))`);   // the walk reads this set
  await evalJson(`(dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyD', key: 'd', ctrlKey: true, bubbles: true })), true)`);
  check("CD1 Ctrl+D = create {from: pt}: ONE act", await waitDisk(() => myActs().length === nD + 1 && myActs().at(-1).e.body.args.from === IDS.of("pt")), myActs().slice(nD).map((a) => a.e.body?.args));
  const me1 = await evalJson(`import('/lib/player/controller.js').then((m) => [m.myState.pos.x, m.myState.pos.y, m.myState.pos.z])`);
  check("CD2 …and the chord never counts as a held D, so it can't strafe the body (the walk reads the held set)", heldD === false && Math.hypot(me1[0] - me0[0], me1[2] - me0[2]) < 0.05, { heldD, me0, me1 });
  // the copy reselects ITSELF 400 ms after it lands unless the selection changed since (edit/panels.js duplicate: Sel.mark()):
  // re-selecting pt while pt is still selected changes nothing, so clear first; then the late reselect stands down
  await page(`(await import('/lib/edit/selection.js')).clear(); (await import('/lib/scene-graph.js')).sceneSelect('pt'); return true;`);
  await waitFor(`import('/lib/scene-graph.js').then((m) => m.sceneSelected() === 'pt')`, 3000);
  await key("KeyD", { ctrlKey: true });
  check("CD3 the second copy of the same unlinked thing says copies are independent, and points at Save as blueprint", await waitFor(`/independent/.test(document.getElementById('hintbar')?.textContent ?? '') && /Save as blueprint/.test(document.getElementById('hintbar').textContent)`, 4000), await evalJson(`document.getElementById('hintbar')?.textContent`));

  // where a value came from (R 10-04): each card's tooltip says who last set it and when, and the cards end in "last change"
  await page(`(await import('/lib/scene-graph.js')).sceneSelect('pt'); return true;`);
  const provOK = await waitFor(`(() => { const g = [...document.querySelectorAll('[data-frame="inspector"] .sp-group')].find((b) => /Transform/.test(b.textContent)); const row = g?.closest('[title]'); return !!row && /(set by|as made by) .+ · (just now|\\d+ min ago)/.test(row.title); })()`, 6000);
  check("PR1 the Transform card's tooltip says who last set it, and when", provOK, await evalJson(`[...document.querySelectorAll('[data-frame="inspector"] .sp-group')].find((b) => /Transform/.test(b.textContent))?.closest('[title]')?.title`));
  check("PR2 the cards end in one 'last change' line (the doorway to History)", await waitFor(`[...document.querySelectorAll('[data-frame="inspector"] .sp-row, [data-frame="inspector"] [class*="sp-f"]')].some((r) => /last change/i.test(r.textContent) && /(just now|min ago)/.test(r.textContent))`, 4000), await evalJson(`[...document.querySelectorAll('[data-frame="inspector"] *')].map((r) => r.textContent).find((t) => /last change/i.test(t))`));

  // drivers are ordinary cards; a driven field's ~ leads to its driver (R 10-04: follow Blender/Unity/Godot/Roblox/Resonite)
  const mset = await page(`const r = await (await import('/lib/net.js')).sendRequest('set', { id: 'pt', component: 'motion', value: { type: 'pendulum', axis: [0, 0, 1], amp: 0.1, period: 3 } }); return JSON.stringify(r?.ok);`);
  // a duplicate earlier in the run reselects its copy 400 ms after it lands unless the selection changed: clear, then select
  await page(`(await import('/lib/edit/selection.js')).clear(); (await import('/lib/scene-graph.js')).sceneSelect('pt'); return true;`);
  await waitFor(`import('/lib/scene-graph.js').then((m) => m.sceneSelected() === 'pt')`, 3000);
  await waitFor(`!!document.querySelector('[data-frame="inspector"] .sp-drv')`, 5000);
  // fold the Motion card first, so the jump has to open it
  await evalJson(`(() => { const h = [...document.querySelectorAll('[data-frame="inspector"] .sp-group')].find((b) => /Pendulum/.test(b.textContent)); if (h && /▾/.test(h.textContent)) h.click(); return true; })()`);
  check("DR0 (setup) the Pendulum card starts folded", await waitFor(`[...document.querySelectorAll('[data-frame="inspector"] .sp-group')].some((b) => /▸\\s*Pendulum/.test(b.textContent))`, 2000));
  await sleep(300);
  const drv = await evalJson(`document.querySelector('[data-frame="inspector"] .sp-drv')?.title ?? null`);
  check("DR1 a driven channel's ~ says what drives it, and that a click goes there", /driven by its Pendulum \(motion\) — click to go to its card/.test(drv ?? ""), { mset, drv });
  await evalJson(`(document.querySelector('[data-frame="inspector"] .sp-drv')?.click(), true)`);
  check("DR2 …clicking it opens the Pendulum card (it was folded)", await waitFor(`[...document.querySelectorAll('[data-frame="inspector"] .sp-group')].some((b) => /▾\\s*Pendulum/.test(b.textContent))`, 3000), await evalJson(`[...document.querySelectorAll('[data-frame="inspector"] .sp-group')].map((b) => b.textContent)`));
  await page(`await (await import('/lib/net.js')).sendRequest('delete', { id: 'pt', component: 'motion' }); return true;`);

  // History (R 10-04, research 56): a tab beside the Inspector; the 'last change' line opens it; one thing's acts, Older… pages
  await page(`(await import('/lib/scene-graph.js')).sceneSelect('pt'); return true;`);
  await waitFor(`import('/lib/scene-graph.js').then((m) => m.sceneSelected() === 'pt')`, 3000);
  check("HT1 the right column has Inspector | Attributes | History tabs (Attributes: R 10-10)", await evalJson(`JSON.stringify([...document.querySelectorAll('.edit-rtabs .edit-tab')].map((b) => b.textContent)) === '["Inspector","Attributes","History"]'`));
  await waitFor(`[...document.querySelectorAll('[data-frame="inspector"] .sp-btn')].some((b) => /History ›/.test(b.textContent))`, 4000);
  await evalJson(`([...document.querySelectorAll('[data-frame="inspector"] .sp-btn')].find((b) => /History ›/.test(b.textContent)).click(), true)`);
  check("HT2 the Inspector's 'last change … History ›' opens the History tab", await waitFor(`document.querySelector('.edit-right')?.dataset.tab === 'history' && getComputedStyle(document.querySelector('[data-frame="history"]')).display !== 'none' && getComputedStyle(document.querySelector('[data-frame="inspector"]')).display === 'none'`, 3000));
  const hrows = async () => evalJson(`[...document.querySelectorAll('[data-frame="history"] .sp-info')].map((x) => x.textContent)`);
  check("HT3 it lists this thing's acts, newest first, with who and what (pt's motion set and deleted above)", await waitFor(`(() => { const t = [...document.querySelectorAll('[data-frame="history"] .sp-info')].map((x) => x.textContent); const i = t.findIndex((x) => /delete.*motion/.test(x)), j = t.findIndex((x) => /set.*motion/.test(x)); return i >= 0 && j > i; })()`, 5000), await hrows());
  // enough acts to page: 25 label sets on pt, then Older… must reach back to the motion set
  // each set must land: the authority's rate (600 entries per actor per 10 s, gate.js RATE_DEFAULT) refuses a burst with code
  // 'rate' and no trace, which would leave a hole in the history; a refused set waits and is sent again, as the refusal says
  const landed = await page(`const n = await import('/lib/net.js'); let ok = 0, waited = 0;
    for (let k = 0; k < 25; k++) for (let t = 0; t < 15; t++) { const r = await n.sendRequest('set', { id: 'pt', component: 'label', value: 'pt ' + k });
      if (r?.ok) { ok++; break; } if (r?.refused?.code !== 'rate') return { ok, k, refused: r?.refused ?? null }; waited++; await new Promise((z) => setTimeout(z, 1000)); }
    return { ok, waited };`);
  check("(setup) all 25 label sets land (a rate refusal waits out the window and is sent again)", landed?.ok === 25, landed);
  // the panel re-reads its newest page when the thing changes: HT4/HT5 read it once it has caught up with the last set.
  // Wait for the last set's ROW ('→ "pt 24"'), not just the words: the panel's own title says "pt 24" as soon as the label
  // lands, while the page on screen may still be one taken mid-stream
  const caught = await waitFor(`[...document.querySelectorAll('[data-frame="history"] .sp-info')].some((x) => /→ "pt 24"/.test(x.textContent))`, 8000);
  if (!caught) throw new Error(`HT4 setup: the panel never showed the last set's row: ${JSON.stringify((await hrows() as string[]).slice(0, 3))}`);
  check("HT4 a long history shows a page and an Older… button", await waitFor(`[...document.querySelectorAll('[data-frame="history"] .sp-btn')].some((b) => /Older/.test(b.textContent))`, 5000), await hrows());
  { const rows = await hrows() as string[];
    check("HT5 …the first page doesn't reach back to the motion yet", !rows.some((x) => /set.*motion/.test(x)), { n: rows.length, first: rows.slice(0, 3), motion: rows.filter((x) => /motion/.test(x)), last: rows.slice(-3) }); }
  // click Older… the moment it is there (a repaint rebuilds the panel's rows; the button is found and clicked in one step)
  await waitFor(`(() => { const b = [...document.querySelectorAll('[data-frame="history"] .sp-btn')].find((x) => /Older/.test(x.textContent)); if (!b) return false; b.click(); return true; })()`, 5000);
  if (process.env.SHOT_DIR) { const r = await cdp.send('Page.captureScreenshot', { format: 'png' }); (await import('node:fs')).writeFileSync(`${process.env.SHOT_DIR}/history-tab.png`, Buffer.from(r.data, 'base64')); }
  check("HT6 …Older… reads further back and finds it", await waitFor(`[...document.querySelectorAll('[data-frame="history"] .sp-info')].some((x) => /set.*motion/.test(x.textContent))`, 5000), (await hrows() as string[]).length);
  // HT7: a history read the authority refuses must not leave "reading the log…" up forever. The page itself answers this
  // thing's history reads with a refusal while __ht7block is set; the panel must say so, and read again by itself once the
  // block is lifted (HT7b). Its setup failing fails HT7, not the whole run.
  try { const made: any = await page(`return (await import('/lib/net.js')).sendRequest('create', { components: { transform: { pos: [3, 0, 3] }, label: 'ht7 stone' } });`);
    const hid = made?.refs?.[0]?.id; if (!hid) throw new Error(`HT7 setup: the stone wasn't created: ${JSON.stringify(made)}`);
    await waitFor(`import('/lib/world.js').then((m) => m.entities.has(${JSON.stringify(hid)}))`);
    await page(`const n = await import('/lib/net.js'); const ws = n.net.ws, send = ws.send.bind(ws); window.__ht7 = 0; window.__ht7block = true;
      ws.send = (d) => { const m = JSON.parse(d); if (m.type === 'request' && m.verb === 'history' && m.args?.id === ${JSON.stringify(hid)} && window.__ht7block) { window.__ht7++;
        setTimeout(() => ws.onmessage({ data: JSON.stringify({ type: 'reply', id: m.id, reply: { ok: false, refused: { code: 'rate', reason: 'more than 60 messages in a second' } } }) }), 50); return; }
        return send(d); }; return true;`);
    await page(`(await import('/lib/scene-graph.js')).sceneSelect(${JSON.stringify(hid)}); return true;`);
    if (!(await waitFor(`import('/lib/scene-graph.js').then((m) => m.sceneSelected() === ${JSON.stringify(hid)})`, 3000))) throw new Error("HT7 setup: the stone isn't selected");
    const said = await waitFor(`window.__ht7 >= 1 && /couldn.t read the log/.test(document.querySelector('[data-frame="history"]')?.textContent ?? '')`, 4000);
    check("HT7 a refused history read says so (not 'reading the log…' forever)", said, await evalJson(`({ refused: window.__ht7, text: (document.querySelector('[data-frame="history"]')?.textContent ?? '').slice(0, 200) })`));
    await page(`window.__ht7block = false; return true;`);
    check("HT7b …and once the authority answers again, the panel reads it by itself (no change needed)", await waitFor(`/created/.test(document.querySelector('[data-frame="history"]')?.textContent ?? '')`, 6000),
      await evalJson(`(document.querySelector('[data-frame="history"]')?.textContent ?? '').slice(0, 200)`));
  } catch (e) { check("HT7 (setup)", false, String((e as Error)?.message ?? e)); }
  // HT8: a re-read still queued for the thing you just left must not take the panel from the one you selected (it took a
  // newer generation, and both replies were dropped as stale: "reading the log…" until the next change). Instead of racing
  // wall-clock timers against CDP/WS round trips (which flaked on macOS under 484 ms frame gaps), hold A's first read and
  // B's read behind explicit release gates: select A, mutate A while A's first read is held (queueing A's re-read), select
  // B, release A's first read and wait for its reply (so A's queued re-read drains while B's read is still in flight), then
  // release B's read. B's history must arrive and A's stale re-read must never send.
  try { const mk = async (label: string, at: number[]) => { const made: any = await page(`return (await import('/lib/net.js')).sendRequest('create', { components: { transform: { pos: ${JSON.stringify(at)} }, label: ${JSON.stringify(label)} } });`);
      const id = made?.refs?.[0]?.id; if (!id) throw new Error(`HT8 setup: ${label} wasn't created: ${JSON.stringify(made)}`);
      await waitFor(`import('/lib/world.js').then((m) => m.entities.has(${JSON.stringify(id)}))`); return id; };
    const a = await mk("ht8 a", [4, 0, 4]), b = await mk("ht8 b", [5, 0, 5]);
    await page(`const n = await import('/lib/net.js'); const ws = n.net.ws, send = ws.send.bind(ws);
      window.__ht8 = 0; window.__ht8B = 0; window.__ht8AReply = false; window.__ht8T0 = 0;
      const held = { a: [], b: [] }; let firstAId = null;
      const onMsg = (ev) => { try { const m = JSON.parse(ev.data); if (m.type === 'reply' && firstAId && m.id === firstAId) queueMicrotask(() => queueMicrotask(() => queueMicrotask(() => { window.__ht8AReply = true; }))); } catch {} };
      ws.addEventListener('message', onMsg);
      window.__ht8Cleanup = () => { ws.removeEventListener('message', onMsg); delete ws.send; };
      window.__ht8Release = (k) => { const list = held[k].splice(0); for (const d of list) send(d); return list.length; };
      ws.send = (d) => { const m = JSON.parse(d); if (m.type === 'request' && m.verb === 'history' && (m.args?.id === ${JSON.stringify(a)} || m.args?.id === ${JSON.stringify(b)})) {
          if (m.args.id === ${JSON.stringify(a)}) { window.__ht8++; if (window.__ht8 === 1) { firstAId = m.id; window.__ht8T0 = performance.now(); held.a.push(d); return; } }
          else { window.__ht8B++; if (window.__ht8B === 1) { held.b.push(d); return; } }
        }
        return send(d); }; return true;`);
    await page(`(await import('/lib/scene-graph.js')).sceneSelect(${JSON.stringify(a)}); return true;`);
    if (!(await waitFor(`window.__ht8 >= 1`, 3000))) throw new Error("HT8 setup: A's history was never read");
    // A changes while its first read is held: its re-read queues behind the one in flight; then B is selected
    const setA: any = await page(`return (await import('/lib/net.js')).sendRequest('set', { id: ${JSON.stringify(a)}, component: 'label', value: 'ht8 a2' });`);
    if (!setA?.ok) throw new Error(`HT8 setup: A's change was refused: ${JSON.stringify(setA)}`);   // no change, no queued re-read: the test would prove nothing
    // the panel repainted with A's new name: historyFields saw the new key and queued A's re-read (A's first read is still held)
    if (!(await waitFor(`/history of\\s*ht8 a2/.test(document.querySelector('[data-frame="history"]')?.textContent ?? '')`, Math.round(3000 * WAIT_SCALE)))) throw new Error("HT8 setup: the panel never showed A's change");
    await page(`(await import('/lib/scene-graph.js')).sceneSelect(${JSON.stringify(b)}); return true;`);
    if (!(await waitFor(`window.__ht8B >= 1`, 3000))) throw new Error("HT8 setup: B's history was never read");
    const atSelect = await evalJson(`window.__ht8`);
    if (atSelect !== 1) throw new Error(`HT8 setup: A's re-read went out before B was selected (A reads at select: ${atSelect})`);
    // release A's first read while B's read is still held; wait for A's reply AND latestRead(250)'s gap so A's queued re-read drains first
    await page(`return window.__ht8Release('a');`);
    if (!(await waitFor(`window.__ht8AReply === true && performance.now() - window.__ht8T0 >= 350`, 4000))) throw new Error("HT8 setup: A's held read never replied");
    await page(`return window.__ht8Release('b');`);
    const got = await waitFor(`/history of\\s*ht8 b/.test(document.querySelector('[data-frame="history"]')?.textContent ?? '') && /created/.test(document.querySelector('[data-frame="history"]')?.textContent ?? '')`, Math.round(6000 * WAIT_SCALE));
    const after = await evalJson(`window.__ht8`);   // with the fix the queued re-read never sends (1); without it, it does (2)
    check("HT8 a re-read still queued for the thing you left doesn't take the panel (the selected thing's history arrives, A's stale re-read never sends)", got && after === 1,
      await evalJson(`({ heldReadsOfA: window.__ht8, text: (document.querySelector('[data-frame="history"]')?.textContent ?? '').slice(0, 200) })`));
  } catch (e) { check("HT8 (setup)", false, String((e as Error)?.message ?? e)); }
  await page(`window.__ht8Cleanup?.(); return true;`).catch(() => null);
  await page(`(await import('/lib/scene-graph.js')).sceneSelect(null); return true;`).catch(() => null);
  await evalJson(`(document.querySelector('.edit-rtabs .edit-tab[data-tab="inspector"]').click(), true)`);

  // ---- GR: the ground panel writes in a world (R 10-06): each button is a request the authority records (set @world
  // terrain / grass) ----
  { const st4 = () => fold(entries());
    const gpanel = `const d = document.createElement('div'); document.body.appendChild(d); (await import('/lib/edit/ground-panel.js')).paintGround(d); window.__gp = d;
      window.__gbtn = (re) => [...window.__gp.querySelectorAll('button, .sp-btn')].find((b) => re.test(b.textContent)); return true;`;
    await page(gpanel);
    check("GR0 (setup) the ground panel paints, with its palette (async: wait for the button)", await waitFor(`!!window.__gbtn?.(/reshuffle/i)`), await evalJson(`window.__gp?.textContent?.slice(0, 200)`));
    const t0 = JSON.stringify(st4().entities["@world"]?.c?.terrain ?? null); let n0 = myActs().length;
    await evalJson(`(window.__gbtn(/reshuffle/i).click(), true)`);
    check("GR1 reshuffle is ONE act, set @world terrain, and the ground changed", await waitDisk(() => myActs().length === n0 + 1 && myActs().at(-1).e.verb === "set" && JSON.stringify(st4().entities["@world"]?.c?.terrain ?? null) !== t0),
      { acts: myActs().slice(n0).map((a) => a.e.verb), refused: await evalJson(`__refused.map((r) => r.text)`), toasts: await evalJson(`[...document.querySelectorAll('.toast')].map((t) => t.textContent.slice(0, 160))`) });
    n0 = myActs().length; await evalJson(`(window.__gbtn(/grow/i).click(), true)`);
    check("GR2 grow plants grass: set @world grass", await waitDisk(() => myActs().length === n0 + 1 && !!st4().entities["@world"]?.c?.grass), { acts: myActs().slice(n0).map((a) => a.e.verb), refused: await evalJson(`__refused.map((r) => r.text)`) });
    n0 = myActs().length; await evalJson(`(window.__gbtn(/^mow$/i).click(), true)`);
    check("GR3 mow clears it: one act, and @world has no grass", await waitDisk(() => myActs().length === n0 + 1 && !st4().entities["@world"]?.c?.grass), { acts: myActs().slice(n0).map((a) => a.e.verb), refused: await evalJson(`__refused.map((r) => r.text)`) });
    // GR4: the tint row writes what the Build tab's recipe writes: the first layer recoloured, its repeat and
    // every later layer kept (it replaced them with one layer at repeat 16)
    const two = [{ color: 0x112233, repeat: 4 }, { color: 0x445566, repeat: 8 }];
    const set2 = await page(`const n = await import('/lib/net.js'); const t = (await import('/lib/world.js')).currentTerrainArgs(); return JSON.stringify(await n.sendRequest('set', { id: '@world', component: 'terrain', value: { ...t, layers: ${JSON.stringify(two)} } }));`);
    check("GR4 (setup) a two-layer terrain is set, and the page has it", await waitDisk(() => st4().entities["@world"]?.c?.terrain?.layers?.length === 2)
      && await waitFor(`import('/lib/world.js').then((w) => w.currentTerrainArgs()?.layers?.length === 2)`, 4000), set2);
    n0 = myActs().length;
    await evalJson(`(() => { const sel = [...window.__gp.querySelectorAll('.row')].find((r) => (r.querySelector('.nm')?.textContent ?? '').toLowerCase() === 'tint')?.querySelector('select'); sel.value = [...sel.options].map((o) => o.value).find((v) => v !== sel.value); sel.onchange(); return true; })()`);
    const layersAfter = () => st4().entities["@world"]?.c?.terrain?.layers ?? [];
    check("GR4 the tint row recolours the first layer and keeps its repeat and the second layer (the Build tab's recipe)", await waitDisk(() => myActs().length === n0 + 1 && layersAfter()[0]?.color !== two[0].color) && layersAfter().length === 2 && layersAfter()[0].repeat === 4 && JSON.stringify(layersAfter()[1]) === JSON.stringify(two[1]),
      { layers: layersAfter(), acts: myActs().slice(n0).map((a) => a.e.verb) });
    await evalJson(`(window.__gp.remove(), true)`); }

  // ---- EG: the builder's grid is an editor's overlay (edit/edit-grid.js): drawn in builder mode only, for this viewer
  // only, on the level the ground stands at. The ground a visitor sees carries no grid of its own ----
  { const grid = () => page(`const g = await import('/lib/edit/edit-grid.js'); await g.editGridShown().ready; const s = g.editGridShown(); return { shown: s.shown, y: s.y, wanted: g.editGridWanted(), kept: localStorage.getItem('ew-edit-grid') };`);
    const mode = (on: boolean) => evalJson(`import('/lib/edit/build.js').then((m) => m.setBuildMode(${on}, { quiet: true }))`);
    await mode(true); const building = await grid();
    await mode(false); const looking = await grid();
    await mode(true); const again = await grid();
    check("EG1 the builder's grid is drawn in builder mode and not while looking", building.shown === true && looking.shown === false && again.shown === true, { building, looking, again });
    await page(`(await import('/lib/edit/edit-grid.js')).setEditGridShown(false); return true;`); const off = await grid();
    await page(`(await import('/lib/edit/edit-grid.js')).setEditGridShown(true); return true;`); const on = await grid();
    check("EG2 Viewport ▾ grid switches it off in builder mode, and the choice is kept on this device", off.shown === false && off.kept === "0" && on.shown === true && on.kept === "1", { off, on });
    const lifted = await page(`const w = await import('/lib/world.js'), g = await import('/lib/edit/edit-grid.js'); const keep = w.currentTerrainArgs();
      w.applyTerrainState({ kind: 'flat', height: 0.5 }); const up = g.editGridShown().y; w.applyTerrainState(keep); return { up, back: g.editGridShown().y };`);
    check("EG3 it lies on the level the ground stands at: a flat ground at 0.5 m carries it there, and it comes back", lifted.up === 0.5 && lifted.back === 0, lifted); }

  // ---- ST: a seat on a socket that's switched off is no seat on the client either (review 10-12 S3-3) ----
  // The authority clears its record when a socket is disabled; the occupant's own client must let go too (not stay mounted,
  // sending seat {to} frames), so a second body can't come to render on the same socket after a re-enable.
  { const made = await page(`const n = await import('/lib/net.js');
      const a = await n.sendRequest('create', { id: 'ststool', model: '${CRATE}', place: { at: [7, 7] } });
      const b = await n.sendRequest('create', { id: 'ststool-seat', components: { parent: { to: 'ststool' }, transform: { pos: [0, 0.5, 0] }, socket: { name: 'seat' }, station: { action: 'sit' } } });
      return JSON.stringify([a.ok, b.ok]);`);
    const mine = `Promise.all([import('/lib/world.js'), import('/lib/base.js')]).then(([w, b]) => w.avatarMounts.get(b.CONFIG.name)?.to ?? null)`;
    const stSeat = seatAt('ststool-seat', 'ststool');
    check("ST setup: the seat is on my client where I could sit on it (its socket folded, its host in my scene)", await waitFor(`${stSeat}.then((s) => !!s.at)`), await evalJson(stSeat));
    const tried = await page(`return (await import('/lib/player/local-body.js')).trySitOn('ststool');`);   // false: no seat found
    const sat = await waitFor(`${mine}.then((t) => t === 'ststool-seat')`);
    // a refused `use` only reaches chat (local-body.js trySitOn), so an unseated row carries the chat's tail
    const said = sat ? null : await evalJson(`document.querySelector('#chatlog')?.innerText.slice(-300) ?? null`);
    // seated, my presence carries a q (the frame reach-gate.ts turns its capsule by); shape only: this socket isn't rotated
    const seatedQ = await waitFor(`import('/lib/player/controller.js').then((m) => Array.isArray(m.myState.q) && m.myState.q.length === 4)`, 3000);
    check("ST0 seated, my state carries a 4-element q (shape only; the value isn't checked against the socket)", seatedQ, await evalJson(`import('/lib/player/controller.js').then((m) => m.myState.q ?? null)`));
    const off = await page(`return JSON.stringify((await (await import('/lib/net.js')).sendRequest('set', { id: 'ststool-seat', component: 'disabled', value: true })).ok);`);
    const up = await waitFor(`${mine}.then((t) => t === null)`);
    const closed = await evalJson(`import('/lib/world.js').then((w) => w.seatSocket('ststool-seat') === null)`);
    check("ST1 sitting on a socket that is then switched off: my client lets go of it (no seat), and reads it as no seat", made === "[true,true]" && sat && off === "true" && up && closed, { made, tried, sat, said, off, up, closed, now: await evalJson(mine) });
    await page(`await (await import('/lib/net.js')).sendRequest('delete', { id: 'ststool' }); return true;`); }

  // ---- the page's own fold, at the end ----
  check("B3 the page's fold = the log on disk (digest), after everything above", await waitFor(`Promise.all([import('/lib/net.js'), import('/shared/protocol/fold.js')]).then(([n, f]) => f.digest(n.replica.st) === '${digest(disk())}')`), [await evalJson(`Promise.all([import('/lib/net.js'), import('/shared/protocol/fold.js')]).then(([n, f]) => f.digest(n.replica.st))`), digest(disk())]);
  check("B4 the page's state.st (what its realizers draw from) is the view of its own fold: entries ingested, no resync, and state.st = viewState(its fold) (no v1 verb sent is B5; that the server sends it no `log` entries is server-check S8)", await evalJson(`Promise.all([import('/lib/net.js'), import('/lib/state.js'), import('/shared/protocol/view.js'), import('/shared/view-diff.js')]).then(([n, s, r, d]) => { const x = d.diffView(s.state.st, r.viewState(n.replica.st)); return n.replica.stats.ingested > 10 && n.replica.stats.resyncs === 0 && !x.things.length && !x.world.length; })`), await evalJson(`Promise.all([import('/lib/net.js'), import('/lib/state.js'), import('/shared/protocol/view.js'), import('/shared/view-diff.js')]).then(([n, s, r, d]) => ({ stats: n.replica.stats, diff: d.diffView(s.state.st, r.viewState(n.replica.st)) }))`));
  check("B4b the fold's edge index (replica childrenOf/ancestors, kept op by op) agrees with the view at the end of a run that mounted, unparented and deleted, and is not empty where the view has edges", await evalJson(`Promise.all([import('/lib/debug/parity.js'), import('/lib/world.js'), import('/lib/state.js')]).then(([p, w, s]) => { const r = p.foldParity(); const E = s.state.st.entities; const edged = Object.keys(E).filter((id) => E[id].parent?.to); return r.edgeDiffs.length === 0 && r.checked > 0 && edged.every((id) => w.ancestorsOf(id)[0] === E[id].parent.to && w.childrenOf(E[id].parent.to).includes(id)); })`), await evalJson(`Promise.all([import('/lib/debug/parity.js'), import('/lib/world.js'), import('/lib/state.js')]).then(([p, w, s]) => { const E = s.state.st.entities; return { edge: p.foldParity().edgeDiffs, edged: Object.keys(E).filter((id) => E[id].parent?.to).map((id) => [id, E[id].parent.to, w.ancestorsOf(id), w.childrenOf(E[id].parent.to)]) }; })`));
  // a UI verb path (the chat box sends through net.js say() → sendRequest('say')), driven for real so B5 has a subject
  await evalJson(`(() => { const t = document.getElementById('chatline'); t.focus(); t.value = 'hello from the page (3c)'; t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })); return true; })()`);
  check("B5a the chat box's line (a UI verb) reaches the log, as the person's say", await waitDisk(() => entries().some((e) => e?.kind === "say" && e.actor === MY() && e.body?.text === "hello from the page (3c)")), entries().filter((e) => e?.kind === "say").slice(-2));
  check("B5 the page sent no v1 verb to the world up to here (the chat line included): every UI verb was spelled as a request at the page (3c)", await evalJson(`window.__v1sent.length === 0`), await evalJson(`window.__v1sent.slice(0, 10)`));
  // ---- CP: the Commons parity audit (old world → new) (10-06): what a person who isn't in the editor sees ----
  { const lines = () => evalJson(`[...document.querySelectorAll('#chatlog .line')].map((l) => l.textContent)`);
    const type = (text: string) => evalJson(`(() => { const t = document.getElementById('chatline'); t.focus(); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })); return true; })()`);
    const lineLike = (re: string, ms = 5000) => waitFor(`[...document.querySelectorAll('#chatlog .line')].some((l) => ${re}.test(l.textContent))`, ms);
    // CP1 role narration names people (the setup above made bob a builder: "editbot made u-… builder")
    check("CP1 the role narration names the person, not their u-… id", await lineLike(`/made bob builder/`, 3000) && !(await lines() as string[]).some((l) => /made u-[a-z2-7]{20}/.test(l)), (await lines() as string[]).filter((l) => /made /.test(l)));
    // CP2 /role <name> is the authority's role (it read v1's role map by name: "bob holds no role here (visitor)")
    await type("/role bob");
    check("CP2 /role bob says builder (the authority's role)", await lineLike(`/bob: builder/`), (await lines() as string[]).slice(-3));
    await type("/role");
    check("CP2 …and /role is mine: owner", await lineLike(`/you: owner/`), (await lines() as string[]).slice(-3));
    // CP3 /use <thing> with no action does its one action (it sent 'use', which the bell doesn't do)
    { const r = await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('create', { id: 'bell', model: '${CRATE}', components: { label: 'bell', reactions: { ring: { kind: 'set', component: 'label', value: 'rung' } } }, place: { at: [4, 4] } })).ok;`);
      await waitFor(`import('/lib/world.js').then((m) => m.entities.has('bell'))`);
      await type("/use bell");
      check("CP3 /use bell rings it: the authority did its one action (the label is on the record)", r && await (async () => { const bid = await evalJson(`'bell'`); /* the page made it: its id, read in the page */ return waitDisk(() => disk().entities[bid]?.c.label === "rung"); })(), { r, refused: await evalJson(`__refused.map((x) => x.text).slice(-2)`) }); }
    // CP5 a spoken utterance arriving in two says is one chat line again (the port dropped the trio)
    { await bobReq("say", { text: "the first half", spoken: true, utt: 41 }); await bobReq("say", { text: "and the rest", spoken: true, utt: 41 });
      check("CP5 a spoken utterance's continuation merges into its line", await lineLike(`/the first half and the rest/`), (await lines() as string[]).slice(-3)); }
    let carlId = "";
    // CP4 (setup) carl visits, speaks and leaves, BEFORE the page reconnects (CP6): a page that never saw him arrive
    { const carl = new WebSocket(BASE.replace("http", "ws") + "/ws"); await new Promise((r, j) => { carl.onopen = r; carl.onerror = j; });
      carl.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); if (m.type === "snapshot") { carlId = m.actor; carl.send(JSON.stringify({ type: "request", id: 1, verb: "say", args: { text: "carl was here" } })); } };
      carl.send(JSON.stringify({ type: "join", hello: helloOf(), world: WORLD, id: "carl", avatar: "", replica: true }));
      await waitDisk(() => entries().some((e) => e?.kind === "say" && e.body?.text === "carl was here")); carl.close(); await sleep(300); }
    // CP6 a line typed while reconnecting is queued, then sent (the port dropped it as 'offline')
    // the first redial is random in [0, 1.2 s] (shared/redial.js), so redials are held here until the queued line is seen
    { await evalJson(`(window.__holdWs = true, window.WebSocket = new Proxy(window.WebSocket, { construct: (W, [u, p]) => new W(window.__holdWs ? String(u).replace('/ws', '/ws-held') : u, p) }), true)`);
      await evalJson(`import('/lib/net.js').then((m) => (m.net.ws.close(), true))`);
      await waitFor(`import('/lib/net.js').then((m) => !m.net.joined)`, 3000);
      await type("typed while away");
      check("CP6 typed while disconnected: the page says it's queued", await lineLike(`/queued “typed while away” — will send once reconnected/`, 3000), (await lines() as string[]).slice(-2));
      await evalJson(`(window.__holdWs = false, true)`);
      check("CP6 …and it reaches the log once the page is back", await waitDisk(() => entries().some((e) => e?.kind === "say" && e.actor === MY() && e.body?.text === "typed while away"), 20000), (await lines() as string[]).slice(-3)); }
    // CP4 /ban someone the page never saw: found by name through the world's lookup; everyone is told who, not why
    { const CARL = carlId;
      await type("/ban carl being rude");
      const modf = path.join(worldsDir, WORLD, "world.mod.jsonl");
      check("CP4 /ban carl reaches carl, who left (it said \"carl isn't here\")", !!CARL && await waitDisk(() => fs.existsSync(modf) && fs.readFileSync(modf, "utf8").includes(`"who":"${CARL}"`)), (await lines() as string[]).slice(-3));
      check("CP4 …and the room is told, with names and without the reason", await lineLike(`/⟨editbot⟩ banned ⟨carl⟩ from this world/`) && !(await lines() as string[]).some((l) => /being rude/.test(l)), (await lines() as string[]).slice(-3)); }
    // CP7 a refused say is shown (the rate limit: the reply was ignored, and the line just didn't appear)
    { await page(`const m = await import('/lib/net.js'); await Promise.all(Array.from({ length: 24 }, (_, i) => m.say('flood ' + i))); return true;`);
      check("CP7 a say refused by the rate limit is shown, in words", await lineLike(`/Slow down — .*wasn't sent/`), (await lines() as string[]).slice(-3)); }
    // CP8 the help sheet and the command bar describe the protocol; v1's wording is gone (first-in owners, "everyone else can still build unless", objects flying with /punt)
    { const help = await evalJson(`fetch('/defs').then((r) => r.json()).then((d) => JSON.stringify(d.uiHelp ?? null))`);
      check("CP8 the help sheet carries none of the v1-only lines it had (first in owns, objects fly, everyone else can still build) and says grant * builder", typeof help === "string" && help.length > 100 && !/whoever steps in first|first in owns|Objects fly with|everyone else can still build unless/.test(help) && /grant \* builder/.test(help), String(help).slice(0, 160));
      const listed = await evalJson(`import('/lib/ui/commands/registry.js').then((m) => m.COMMANDS.filter((c) => c.listed !== false).map((c) => c.name + ' ' + c.help).join('\\n'))`);
      check("CP11 the command bar lists /boom (R 10-28: force restored); +gen/+fly are per-person can.generate/.fly (handlers.js /grant)", /^boom /m.test(listed) && /\+gen/.test(listed), listed); }
    // CP9 /grant * builder keeps the world's guest opt-in (a whole-value set wiped it)
    { await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('set', { id: '@world', component: 'default-role', value: { role: 'basic', guests: 'basic' } })).ok;`);   // R 10-21: a new world starts at builder, so /grant * builder must change something
      await sleep(1200);   // CP7's flood is the say budget; this is an act
      await type("/grant * builder");
      check("CP9 /grant * builder sets the default role and keeps guests: 'basic'", await waitDisk(() => { const d = disk().entities["@world"]?.c["default-role"]; return d?.role === "builder" && d?.guests === "basic" && myActs().at(-1)?.e.body?.args?.merge === true; }), disk().entities["@world"]?.c["default-role"]); }
    // CA1 World Settings › Access: the account-age field writes access.minAccountDays, and emptying it removes the key (R 10-07)
    { await page(`const m = await import('/lib/ui/roles-panels.js'); const b = document.createElement('div'); b.id = '__acc'; document.body.append(b); m._test.paintAccess(b); return true;`);
      const field = `document.querySelector('#__acc [data-k=minAccountDays]')`;
      const shown = await evalJson(`!!${field} && ${field}.min === '0' && ${field}.max === '365'`);
      await evalJson(`(() => { const x = ${field}; x.value = '14'; x.onchange(); return true; })()`);
      const set = await waitDisk(() => disk().entities["@world"]?.c.access?.minAccountDays === 14);
      await waitFor(`${field}?.value === '14'`, 4000);
      await evalJson(`(() => { const x = ${field}; x.value = ''; x.onchange(); return true; })()`);
      const cleared = await waitDisk(() => { const a = disk().entities["@world"]?.c.access; return !!a && !("minAccountDays" in a); });
      await evalJson(`(document.getElementById('__acc')?.remove(), true)`);
      check("CA1 World Settings › Access: 'Accounts at least N days old' (0–365) sets access.minAccountDays; emptying it removes it", shown && set && cleared, { shown, set, cleared, access: disk().entities["@world"]?.c.access, refused: await evalJson(`__refused.map((x) => x.text).slice(-2)`) }); }
    // HP: the helm owns the keys and the camera, never both with photo mode (client/main.js: the key:photo binding's run, and the seated frame's updateHelm line)
    { const made = await page(`const n = await import('/lib/net.js');
        const a = await n.sendRequest('create', { id: 'hphull', model: '${CRATE}', components: { drive: { maxSpeed: 4, turnRate: 0.4, climbRate: 4 } }, place: { at: [9, 9] } });
        const b = await n.sendRequest('create', { id: 'hphull-helm', components: { parent: { to: 'hphull' }, transform: { pos: [0, 0.5, 0] }, socket: { name: 'helm' }, station: { action: 'drive', input: { move: 'drive' } } } });
        return JSON.stringify([a.ok || (a.refused?.code + ": " + a.refused?.reason), b.ok || (b.refused?.code + ": " + b.refused?.reason)]);`);
      await evalJson(`(document.activeElement?.blur?.(), true)`);   // CP typed in the chat line: a key there is text
      await evalJson(`import('/lib/edit/build.js').then((m) => (m.setBuildMode(false), true))`);   // build mode's P is the pivot tool
      const footFree = await waitFor(`!document.body.classList.contains('build-mode')`);
      const photo = `import('/lib/player/controller.js').then((c) => c.photoMode)`;
      await key("KeyP"); const onFoot = await waitFor(photo, 2000); await key("KeyP"); const offAgain = await waitFor(`${photo}.then((p) => !p)`, 2000);
      check("HP0 (control) off the helm, P starts photo mode and P again ends it", made === "[true,true]" && onFoot && offAgain, { made, footFree, onFoot, offAgain, now: await evalJson(photo) });
      const hpSeat = seatAt('hphull-helm', 'hphull');
      check("HP setup: the helm is on my client where I could take it (its socket folded, its hull in my scene)", await waitFor(`${hpSeat}.then((s) => !!s.at)`), await evalJson(hpSeat));
      await page(`(await import('/lib/player/local-body.js')).trySitOn('hphull'); return true;`);
      const atHelm = await waitFor(`import('/lib/player/vehicles.js').then((v) => v.helmHull() === 'hphull')`);
      // read in the same tick as the press: the next frame's guard (HP2) would hide a P that got through
      const pAtHelm = await page(`const c = await import('/lib/player/controller.js'); for (const t of ['keydown', 'keyup']) dispatchEvent(new KeyboardEvent(t, { code: 'KeyP', key: 'KeyP', bubbles: true })); return c.photoMode;`);
      check("HP1 at the helm, P doesn't start photo mode (not even for a frame)", atHelm && pAtHelm === false, { atHelm, pAtHelm });
      const startedOn = await page(`const c = await import('/lib/player/controller.js'); if (!c.photoMode) c.togglePhotoMode(); return c.photoMode;`);
      check("HP2 …and a photo mode started anyway (not by the key) is ended by the next frame at the helm", atHelm && startedOn === true && await waitFor(`${photo}.then((p) => !p)`, 3000), { startedOn, now: await evalJson(photo) });
      await page(`(await import('/lib/player/controller.js')).photoMode && (await import('/lib/player/controller.js')).togglePhotoMode(); await (await import('/lib/net.js')).sendRequest('delete', { id: 'hphull' }); return true;`);
      await evalJson(`import('/lib/edit/build.js').then((m) => (m.setBuildMode(true), true))`); }
    // CL: nearbyClimb reads routes from the view; a change to one (disabled, moved) is seen (client/lib/player/climb.js)
    { const ok = await page(`return (await (await import('/lib/net.js')).sendRequest('create', { id: 'clrung', model: '${CRATE}', components: { climb: { points: [[0, 0, 0], [0, 3, 0]] } }, place: { at: [-9, 9] } })).ok ?? 'refused';`);
      const near = (dx: number) => `Promise.all([import('/lib/world.js'), import('/lib/player/climb.js'), import('/lib/core.js')]).then(([w, c, k]) => { const o = w.entities.get('clrung'); if (!o) return null; o.updateWorldMatrix(true, false);
        const p = new k.THREE.Vector3(${dx}, 0, 0).applyMatrix4(o.matrixWorld); return c.nearbyClimb(p)?.host ?? null; })`;
      const found = await waitFor(`${near(0)}.then((h) => h === 'clrung')`);
      check("CL1 a climb route is found at its start", ok && found, await evalJson(near(0)));
      await page(`await (await import('/lib/net.js')).sendRequest('set', { id: 'clrung', component: 'disabled', value: true }); return true;`);
      check("CL2 …switched off, it isn't", found && await waitFor(`${near(0)}.then((h) => h === null)`, 4000), await evalJson(near(0)));
      await page(`const n = await import('/lib/net.js'); await n.sendRequest('delete', { id: 'clrung', component: 'disabled' }); await n.sendRequest('set', { id: 'clrung', component: 'climb', value: { points: [[2, 0, 0], [2, 3, 0]] } }); return true;`);
      check("CL3 …on again with its points moved 2 m, it's found where they are now, not where they were", found && await waitFor(`Promise.all([${near(2)}, ${near(0)}]).then(([a, b]) => a === 'clrung' && b === null)`, 4000), [await evalJson(near(2)), await evalJson(near(0))]);
      await page(`await (await import('/lib/net.js')).sendRequest('delete', { id: 'clrung' }); return true;`); }
    // CW World Settings › World (R 10-14 14:13): capacity and physics — owner-gated, and opening it
    // WRITES NOTHING (defaults written on open would put numbers in the log the owner never chose)
    { const W = `document.querySelector('#__w')`;
      const paint = () => page(`const m = await import('/lib/ui/roles-panels.js'); document.getElementById('__w')?.remove(); const b = document.createElement('div'); b.id = '__w'; document.body.append(b); m._test.paintWorld(b); return true;`);
      // the world has written no capacity: what the panel shows is this server's defaults (schema's, asked once)
      const fresh = !disk().entities["@world"]?.c.capacity;
      // CW1 a basic-role participant sees no dials; the owner sees them with the world's values
      await page(`const n = await import('/lib/net.js'); globalThis.__wasRights = n.net.myRights; n.net.myRights = { ...n.net.myRights, role: 'basic', permissions: [] }; return true;`);
      await paint(); await waitFor(`${W}?.textContent.includes('Entities in this world 10,000')`, 4000);
      const vis = await evalJson(`({ inputs: ${W}.querySelectorAll('input').length, ro: !!${W}.querySelector('.rp-ro'), entities: ${W}.textContent.includes('Entities in this world 10,000'), guests: ${W}.textContent.includes("Guests' entities, together 500"), avatar: ${W}.textContent.includes('Largest avatar (entities) 2,000') })`);
      await page(`const n = await import('/lib/net.js'); n.net.myRights = globalThis.__wasRights; return true;`);
      const n0 = myActs().length, r0 = myRefused();
      await paint(); await sleep(1500); await waitFor(`${W}.querySelector('[data-cap=entities]')?.max === '50000'`, 4000);
      const own = await evalJson(`(() => { const t = ${W}.querySelector('[data-cap=entities]'); const a = ${W}.querySelector('[data-cap=avatar]'); const sk = ${W}.querySelector('[data-cap=shaderKB]'); return { keys: [...${W}.querySelectorAll('input[data-cap]')].map((x) => x.dataset.cap), inputs: ${W}.querySelectorAll('input[data-cap]').length, min: t?.min, max: t?.max, value: t?.value, placeholder: t?.placeholder, avatar: a && { min: a.min, max: a.max, value: a.value, placeholder: a.placeholder }, shaderKB: sk && { min: sk.min, max: sk.max }, phys: ${W}.querySelector('[data-phys]')?.checked, tc: !!${W}.querySelector('[data-tc]') }; })()`);
      check("CW1 World › a basic-role participant sees the numbers (this server's defaults, guests' and avatar's too) and no dials; the owner sees four capacity fields (entities, guestEntities, avatar, shaderKB) with the registry's floor and this server's ceiling (avatar 1–5000; shaderKB has none)", fresh && vis.inputs === 0 && vis.ro && vis.entities && vis.guests && vis.avatar && own.inputs === 4 && JSON.stringify(own.keys) === '["entities","guestEntities","avatar","shaderKB"]' && own.min === "1" && own.max === "50000" && own.avatar?.min === "1" && own.avatar?.max === "5000" && own.shaderKB?.min === "1" && own.shaderKB?.max === "" && own.phys === false && own.tc === false, { fresh, vis, own });
      // CW2 FRESH OPEN WRITES NOTHING: the defaults are shown grey (placeholders), never written
      check("CW2 World › opening it as owner on a world with no capacity sends no set (schema is a read), and shows this server's defaults (10000, avatar 2000) as placeholders", myActs().length === n0 && myRefused() === r0 && own.value === "" && own.placeholder === "10000" && own.avatar?.value === "" && own.avatar?.placeholder === "2000" && !disk().entities["@world"]?.c.capacity, { acts: myActs().slice(n0).map((a) => a.e.body?.args?.component), own, cap: disk().entities["@world"]?.c.capacity ?? null });
      // CW3 an in-range edit: ONE set, component capacity, merge, ONLY the field that changed (a policy number's absence is the server's default)
      await evalJson(`(() => { const x = ${W}.querySelector('[data-cap=entities]'); x.value = '12'; x.onchange(); return true; })()`);
      const wrote = await waitDisk(() => disk().entities["@world"]?.c.capacity?.entities === 12);
      const req = myActs().slice(n0).map((a) => a.e.body?.args);
      check("CW3 World › entities = 12 sends one set {component: 'capacity', merge: true, value: {entities: 12}} and nothing else: the other fields stay absent (this server's defaults)", wrote && req.length === 1 && req[0]?.component === "capacity" && req[0]?.merge === true && JSON.stringify(req[0]?.value) === '{"entities":12}' && JSON.stringify(disk().entities["@world"]?.c.capacity) === '{"entities":12}', { req, cap: disk().entities["@world"]?.c.capacity });
      await waitFor(`${W}.querySelector('[data-cap=entities]')?.value === '12'`, 4000);
      // CW3b out of range: nothing sent, the panel says why in the registry's words
      const n1 = myActs().length, r1 = myRefused();
      await evalJson(`(() => { const x = ${W}.querySelector('[data-cap=entities]'); x.value = '99999'; x.onchange(); return true; })()`);
      await sleep(800);
      const noteTxt = await evalJson(`${W}.querySelector('.rp-cap-note')?.hidden === false ? ${W}.querySelector('.rp-cap-note').textContent : null`);
      check("CW3b World › entities = 99999 sends nothing and the panel shows the refusal (≤ 50000)", myActs().length === n1 && myRefused() === r1 && /≤ 50000/.test(noteTxt ?? "") && await evalJson(`${W}.querySelector('[data-cap=entities]').value === '12'`), { noteTxt, acts: myActs().slice(n1).map((a) => a.e.body?.args) });
      // CW4 training consent is gone (R 10-16 14:16: a server's terms, not a component): the panel has no Training block
      const tcGone = await evalJson(`!${W}.querySelector('[data-tc]') && ![...${W}.querySelectorAll('h4')].some((h) => /training/i.test(h.textContent))`);
      check("CW4 World › no Training block (training-consent isn't a component)", tcGone === true, { tcGone });
      // CW5 physics: on writes {engine} as the gym does (the authority stamps build and tick); off deletes it
      await evalJson(`(() => { const x = ${W}.querySelector('[data-phys]'); x.checked = true; x.onchange(); return true; })()`);
      const peOn = await waitDisk(() => !!disk().entities["@world"]?.c["physics-engine"]?.engine);
      await waitFor(`${W}.querySelector('[data-phys]')?.checked === true`, 4000);
      await evalJson(`(() => { const x = ${W}.querySelector('[data-phys]'); x.checked = false; x.onchange(); return true; })()`);
      const peOff = await waitDisk(() => !disk().entities["@world"]?.c["physics-engine"]);
      check("CW5 World › physics on sets @world.physics-engine {engine}; off deletes it", peOn && peOff, { pe: disk().entities["@world"]?.c["physics-engine"] ?? null, refused: await evalJson(`__refused.map((x) => x.text).slice(-2)`) });
      await evalJson(`(document.getElementById('__w')?.remove(), true)`); }
    // WS4 World Settings is four sections (R 10-20): People & roles holds Roles AND Who may come in; World holds the world
    // rows, and the old-world part only when a translation left something (a fresh world carries nothing).
    { const r = await page(`const m = await import('/lib/ui/roles-panels.js'); const P = document.createElement('div'), W = document.createElement('div'); document.body.append(P, W); m._test.paintPeople(P); m._test.paintWorldAll(W);
        const hs = (b) => [...b.querySelectorAll(':scope > .rp-part')].filter((d) => !d.hidden).map((d) => d.querySelector('.rp-h')?.textContent ?? '(untitled)');
        const out = { people: hs(P), worldParts: [...W.querySelectorAll(':scope > .rp-part')].filter((d) => !d.hidden).length, worldTotal: W.querySelectorAll(':scope > .rp-part').length, peopleFilled: [...P.querySelectorAll('.rp-box')].every((b) => b.childElementCount > 0) }; P.remove(); W.remove(); return out;`);
      check("WS4 World Settings: People & roles shows Roles + Who may come in, both filled; World hides 'Carried over' on a fresh world", JSON.stringify(r?.people) === '["Roles","Who may come in"]' && r?.peopleFilled && r?.worldParts === 1 && r?.worldTotal === 2, r); }
    // A1 (recut A, #260): the authority decides an act on a body for every kind of body, so what arrives APPLIES — a
    // browser body doesn't decide again (it used to, on the everyone row alone, so a friend's allowed shove never landed).
    // With my pushable switch off locally, an arriving shove still knocks me over; then I get up (upAfter: reported, not asserted).
    { const r = await page(`const C = await import('/lib/player/consent.js'), L = await import('/lib/player/local-body.js'), { bus } = await import('/lib/base.js');
        const was = C.pushable(); C.setPushable(false);
        bus.emit('puppet', { by: 'pal', ragdoll: { lean: [2, 0, 0] } });
        await new Promise((ok) => setTimeout(ok, 600)); const down = L.isDowned();
        L.getUp(); C.setPushable(was); await new Promise((ok) => setTimeout(ok, 400)); return { down, upAfter: !L.isDowned() };`);
      check("A1 an act the authority delivered applies to my browser body: a shove lands though my local switch is off (one decider)", r?.down === true, r); }
    // A1b: …and my own no takes theirs off again at once, bones and animation, and leaves the bone I set
    { const touch = (v: boolean) => waitFor(`import('/lib/net.js').then((m) => m.sendRequest('consent', {})).then((r) => r.table.touch === ${v})`);
      const mine = `const C = await import('/lib/player/consent.js'), s = (await import('/lib/player/controller.js')).myState, M = await import('/lib/player/my-body.js'), q = [0, 0, 0.6, 0.8];
        const now = () => [Object.keys(s.pose ?? {}).join(), (M.getMe()?._anims ?? []).filter((l) => l.wantWeight > 0).length];`;
      const was = await page(`${mine} const was = C.posable(); C.setPosable(true); return was;`); await touch(true);
      const no = async (say: string, undo: string) => {
        const on = await page(`${mine} const { bus } = await import('/lib/base.js'), H = await import('/lib/hidden.js'); s.pose = { head: q };
          bus.emit('puppet', { by: 'pal', byActor: 'u-pal', pose: { leftUpperArm: q }, merge: true });
          bus.emit('puppet', { by: 'pal', byActor: 'u-pal', anim: { dur: 1, loop: true, replace: false, tracks: { spine: [{ t: 0, q }] } } });
          const on = now(); ${say}; return on;`);
        await waitFor(`import('/lib/player/controller.js').then((m) => !m.myState.pose?.leftUpperArm)`);
        return { on, off: await page(`${mine} const H = await import('/lib/hidden.js'), off = now(); s.pose = null; ${undo}; return off;`) }; };
      const hid = await no(`H.setHidden('u-pal', 'hide', true, 'pal')`, `H.setHidden('u-pal', 'hide', false, 'pal')`), r = await no(`C.setPosable(false)`, `C.setPosable(${was})`), want = '{"on":["head,leftUpperArm",1],"off":["head",0]}';
      check("A1b turning touch off, or hiding them, lets go of the pose and the animation someone put on me, and not of my own bone", JSON.stringify(r) === want && JSON.stringify(hid) === want, { r, hid }); }
    // RK1 (review 10-14 K3): picking a role from the Roles panel keeps the person's exceptions — the set merges when the entry exists
    { const grant = await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('set', { id: '@world', component: 'roles:${BOB}', value: { role: 'builder', can: { pauseScripts: true } } })).ok;`);
      await waitDisk(() => disk().entities["@world"]?.c[`roles:${BOB}`]?.can?.pauseScripts === true);
      await page(`const m = await import('/lib/ui/roles-panels.js'); document.getElementById('__rk')?.remove(); const b = document.createElement('div'); b.id = '__rk'; document.body.append(b); m._test.paintRoles(b); return true;`);
      await sleep(800);
      const picked = await evalJson(`(() => { const s = [...document.querySelectorAll('#__rk select.rp-change')].find((x) => x.dataset.who === '${BOB}'); if (!s) return 'no-select'; s.value = 'basic'; s.onchange(); return true; })()`);
      const moved = await waitDisk(() => disk().entities["@world"]?.c[`roles:${BOB}`]?.role === "basic");
      const after = disk().entities["@world"]?.c[`roles:${BOB}`];
      check("RK1 Roles › picking a role from the panel keeps the person's `can` exceptions (merge when the entry exists)", grant && picked === true && moved && after?.can?.pauseScripts === true, { picked, after });
      await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('set', { id: '@world', component: 'roles:${BOB}', value: { role: 'builder' } })).ok;`);   // restore for the rows below
      await waitDisk(() => disk().entities["@world"]?.c[`roles:${BOB}`]?.role === "builder"); }
    // CB1 World Settings › Places: emptied boxes delete nothing (R 12-23: what's in Manage world can't be deleted by mistake) and never save a zero box (audit 10-09)
    { const paint = () => page(`const m = await import('/lib/ui/roles-panels.js'); document.getElementById('__pl')?.remove(); const b = document.createElement('div'); b.id = '__pl'; document.body.append(b); m._test.paintPlaces(b); return true;`);
      await paint(); const before = JSON.stringify(disk().entities["@world"]?.c.bounds ?? null);
      await evalJson(`(() => { const q = (s) => document.querySelectorAll('#__pl ' + s); const sp = q('[data-k=spawn]'); [3, 0.5, -2].forEach((v, i) => (sp[i].value = String(v))); q('[data-k=radius]')[0].value = ''; q('[data-save]')[0].click(); return true; })()`);
      const spawned = await waitDisk(() => JSON.stringify(disk().entities["@world"]?.c.spawn?.pos) === "[3,0.5,-2]");
      await waitFor(`import('/lib/net.js').then((m) => m.replica.st?.entities?.['@world']?.c?.spawn?.pos?.[0] === 3)`);
      for (const keys of ["[data-k=min],[data-k=max]", "[data-k=spawn],[data-k=radius]"]) { await paint();
        await evalJson(`(() => { const b = document.getElementById('__pl'); b.querySelectorAll('${keys}').forEach((x) => (x.value = '')); b.querySelector('[data-save]').click(); return true; })()`); }
      await pause("a delete would be on disk by now", 800);
      const after = JSON.stringify(disk().entities["@world"]?.c.bounds ?? null), kept = JSON.stringify(disk().entities["@world"]?.c.spawn?.pos ?? null);
      await evalJson(`(document.getElementById('__pl')?.remove(), true)`);
      check("CB1 Places › Save writes a filled-in spawn, and with the bounds' or the spawn's boxes emptied it deletes neither", spawned && before !== "null" && after === before && kept === "[3,0.5,-2]", { spawned, before, after, kept, toasts: await evalJson(`[...document.querySelectorAll('.toast')].map((t) => t.textContent.slice(0, 100)).slice(-3)`) }); }
    // EK (R 10-15 23:09: "esc doesn't take you back out of fullscreen mode (f11). Right now it toggles your menus"): Esc never
    // hides or restores the panel set (Tab does); F11 is the PAGE's full screen, so the browser's own Esc leaves it; Esc still
    // closes the transient things. Out of build mode (build.js claims Esc there), with two panels open.
    { await evalJson(`import('/lib/edit/build.js').then((m) => (m.setBuildMode(false), true))`);
      { await waitFor(`!document.body.classList.contains('edit-workspace')`); const inks = await evalJson(micInks);
        check("MIC3 outside build mode the same: live = the brand, hot = the attention gold", !inks?.edit && inks?.on === inks?.brand && inks?.ear === inks?.brand && inks?.hot === inks?.attn && inks?.off !== inks?.brand, inks); }
      await page(`const w = await import('/lib/ui/windows.js'); const base = await import('/lib/base.js'); globalThis.__quiet = []; base.bus.on('esc-quiet', (d) => __quiet.push(d)); for (const f of w.allFrames()) f.hide(); w.getFrame('chat')?.show(); w.getFrame('settings')?.show(); document.activeElement?.blur?.(); return true;`);
      const openIds = `import('/lib/ui/windows.js').then((w) => w.allFrames().filter((f) => f.visible).map((f) => f.id).sort().join())`;
      const press = (k: string) => evalJson(`(() => { const e = new KeyboardEvent('keydown', { key: '${k}', code: '${k}', bubbles: true, cancelable: true }); const t = document.activeElement ?? document.body; const ok = t.dispatchEvent(e); t.dispatchEvent(new KeyboardEvent('keyup', { key: '${k}', code: '${k}', bubbles: true })); return { prevented: !ok }; })()`);   // at the focused element, as a real key is: document listeners (a context menu's) see it too
      const before = await evalJson(openIds);
      const claimed = await evalJson(`import('/lib/ui/windows.js').then((w) => w.escapeIsClaimed())`);
      await press("Escape"); await sleep(150);
      const afterEsc = await evalJson(openIds);
      check("EK1 with panels open, Esc does NOT hide them (and says nothing on the bus): Esc is the way out of full screen, never the panel toggle", before === "chat,settings" && claimed === null && afterEsc === before && await evalJson(`__quiet.length === 0`), { before, claimed, afterEsc, quiet: await evalJson(`__quiet`) });
      await press("Escape"); await sleep(150);
      check("EK1b …nor does a second Esc (no toggle back and forth)", await evalJson(openIds) === before && await evalJson(`__quiet.length === 0`), { now: await evalJson(openIds), quiet: await evalJson(`__quiet`) });
      // EK2 Tab hides the set and brings back exactly that set
      const t1 = await press("Tab"); await sleep(150);
      const hid = await evalJson(openIds);
      const t2 = await press("Tab"); await sleep(150);
      const back = await evalJson(openIds);
      check("EK2 Tab hides every open panel ('closed' on the bus), and Tab again restores exactly that set ('restored')", t1.prevented && hid === "" && t2.prevented && back === before && await evalJson(`__quiet.join() === 'closed,restored'`), { t1, hid, t2, back, quiet: await evalJson(`__quiet`) });
      // EK3 F11 is taken (not the browser's chrome-hiding F11, which Esc can't leave) and asks the PAGE for full screen —
      // headless can't truly go full screen, so the request is spied
      await page(`globalThis.__fs = 0; globalThis.__fsWas = Element.prototype.requestFullscreen; Element.prototype.requestFullscreen = function () { if (this === document.documentElement) __fs++; return Promise.resolve(); }; return true;`);
      const f11 = await press("F11"); await sleep(100);
      const fsCalls = await evalJson(`__fs`);
      await page(`Element.prototype.requestFullscreen = globalThis.__fsWas; return true;`);
      check("EK3 F11 is prevented (not the browser's F11) and asks the page's full screen (document.documentElement.requestFullscreen) once", f11.prevented && fsCalls === 1, { f11, fsCalls });
      // EK4 Esc still closes the transient things: a context menu goes, the panels stay
      await page(`const p = await import('/lib/edit/field-panels.js'); p.contextMenu(200, 200, [{ k: 'a', label: 'a' }, { k: 'b', label: 'b' }], () => {}); return true;`);
      const menuUp = await evalJson(`!!document.querySelector('.sp-ctx')`);
      await press("Escape"); await sleep(150);
      check("EK4 Esc still closes an open context menu, and the panels stay where they were", menuUp && await evalJson(`!document.querySelector('.sp-ctx')`) && await evalJson(openIds) === before && await evalJson(`__quiet.join() === 'closed,restored'`), { menuUp, gone: await evalJson(`!document.querySelector('.sp-ctx')`), open: await evalJson(openIds), quiet: await evalJson(`__quiet`) }); }
    // CP10 removed from the world (4006): a line typed after it isn't queued "until the world is back" (it never comes)
    { await evalJson(`import('/lib/net.js').then((m) => (m.net.ws.close(4006, 'test: as if removed'), true))`);
      const rej = await waitFor(`import('/lib/net.js').then((m) => m.net.status === 'rejected')`, 5000);   // the non-retry state CP10's say must meet
      const r = await page(`const m = await import('/lib/net.js'); return await Promise.race([m.say('after removal'), new Promise((res) => setTimeout(() => res('pending'), 3000))]);`);
      check("CP10 a say after removal answers at once, in words, and isn't queued", rej && r?.ok === false && await lineLike(`/“after removal” wasn't sent: not connected/`, 2000) && !(await lines() as string[]).some((l) => /queued “after removal”/.test(l)), { rej, status: await evalJson(`import('/lib/net.js').then((m) => m.net.status)`), r, last: (await lines() as string[]).slice(-2) }); } }
  console.log("  (toasts on screen at the end: " + JSON.stringify(await evalJson(`[...document.querySelectorAll('.toast')].map((t) => t.textContent.slice(0, 120))`)) + ")");
  check("N1 …nor by the end: no seq-gap resync over the whole run", await evalJson(`__gaps.length === 0`), await evalJson(`__gaps.slice(0, 4)`));
  gpuNote = await pageErrors(check, "errors: no page error");
  check("errors: no reader threw into a frozen record (console.error carries what the catch-alls swallow)", await evalJson(`__cerr.length === 0`), await evalJson(`__cerr.slice(0, 3)`));
  bob.close();
} catch (e) { check("the run threw", false, String(e?.stack ?? e)); }
console.log(`[client-check] ${tally.passed} passed, ${tally.failed} failed${tally.note()}${gpuNote}`);
await cleanup(tally.failed ? 1 : 0);
process.exit(tally.failed ? 1 : 0);
