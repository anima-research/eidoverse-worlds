// test/protocol/build-bench.ts — the bench build-probe.ts and multi-move-probe.ts share: a founded scratch world, one
// headless Chromium on it booted into build mode, and bob, a second builder on a plain WebSocket, who sees every drag.
// @ts-nocheck
import fs from "node:fs";
import path from "node:path";
import { scratchBench, mkCheck } from "../harness/harness.ts";
import { readLog, fold } from "../../shared/protocol/fold.js";
import { inPage } from "../harness/idalias.ts";
import { pageWaiter, until, tryUntil } from "../gate/wait.ts";
import { helloOf } from "../../shared/protocol/hello.js";

/** Open the bench (`tag` names its scratch folder) and return what the rows use. The page has booted, bob is in and a
 *  builder, and build mode is open. */
export async function buildBench(tag: string) {
  const ENGINE = path.resolve(import.meta.dir, "../..");
  const ME = "editbot", WORLD = "buildp";
  process.env.TRUST_NAMES = "1";
  const CRATE = "eidoverse/assets/models/crate_large_blue.glb";
  let worldsDir = "";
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
  const cardArmed = (row: string) => until(`${row}: the lock question's card arms (a press can answer it)`, () => evalJson(`import('/lib/edit/confirmcenter.js').then((m) => !('ARM_MS' in m) || document.querySelector('#confirm-center')?.dataset.armed !== undefined)`), { ms: 8000 });
  const waitDisk = async (pred: () => boolean, ms = 8000) => !!(await tryUntil("the world's log on disk", () => pred(), { ms }));
  const key = (code: string, mods: any = {}) => { const m = Object.entries(mods).map(([k, v]) => `${k}: ${v}`).join(", ");
    return evalJson(`dispatchEvent(new KeyboardEvent('keydown', { code: '${code}', key: '${code}', bubbles: true, ${m} })), dispatchEvent(new KeyboardEvent('keyup', { code: '${code}', key: '${code}', bubbles: true, ${m} })), true`); };
  const page = (js: string) => evalJson(`(async () => { ${js} })()`);
  const bob = new WebSocket(BASE.replace("http", "ws") + "/ws"); const replies = new Map(); let rn = 0; let BOB = "";
  const fenceSeen: string[] = [], fenceSent = new Map<string, number>();
  const bobDrags: any[] = [];
  bob.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); if (m.type === "reply") replies.get(m.id)?.(m.reply); if (m.type === "snapshot" && m.actor) BOB = m.actor; if (m.type === "drag") bobDrags.push(m); if (m.type === "typing" && m.state === "tool") fenceSeen.push(m.id); };
  await new Promise((r, j) => { bob.onopen = r; bob.onerror = j; });
  const bobReq = (verb: string, args: any) => new Promise<any>((res) => { const id = `b${++rn}`; replies.set(id, res); bob.send(JSON.stringify({ type: "request", id, verb, args })); setTimeout(() => res({ ok: false, refused: { code: "timeout" } }), 6000); });
  const caughtUp = async () => {
    const r = await page(`return await (await import('/lib/net.js')).sendRequest('inspect', { id: 'mm-box' });`);
    if (!r?.ok) throw new Error(`caughtUp: the fence's read was refused (${r?.refused?.code})`);
    const me = await evalJson(`import('/lib/net.js').then((m) => m.net.myId)`);
    const n = (fenceSent.get(me) ?? 0) + 1; fenceSent.set(me, n);
    await page(`(await import('/lib/net.js')).sendTyping(null, 'tool'); return true;`);
    await until("bob has every sample the page sent (the fence's typing note reached him)", () => fenceSeen.filter((id) => id === me).length >= n);
  };
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: `window.__errs = []; addEventListener('error', (e) => __errs.push('error: ' + e.message));
    window.__refused = []; window.__hints = [];
    import('/lib/base.js').then((m) => { m.bus.on('edit-refused', (e) => __refused.push(e)); m.bus.on('keyhint', (h) => __hints.push(h)); });` });
  await cdp.send("Page.navigate", { url: `${BASE}/?name=${ME}&world=${WORLD}` });
  const secs = (await tryUntil("the client's sections", async () => { const n = (await evalJson(`document.querySelectorAll('.sec').length`).catch(() => 0)) ?? 0; return n >= 4 ? n : null; }, { ms: 80_000, step: 500 })) ?? 0;
  check("boot: the client comes up", secs >= 4, `${secs} sections`);
  if (secs < 4) await die(1, "the page never booted");
  await evalJson(`(() => { const s = document.querySelector('#splash'); if (s) s.style.pointerEvents = 'none'; return true; })()`);
  await waitFor(`import('/lib/net.js').then((m) => m.replicaActive())`);
  bob.send(JSON.stringify({ type: "join", hello: helloOf(), world: WORLD, id: "bob", avatar: "", replica: true }));
  check("(setup) bob is in: his snapshot named him", await waitDisk(() => !!BOB, 8000), BOB);   // not a bare sleep: a slow join under load granted an empty id (bot #391 35)
  check("(setup) the owner makes bob a builder", (await page(`const m = await import('/lib/net.js'); return (await m.sendRequest('set', { id: '@world', component: 'roles:${BOB}', value: { role: 'builder' } })).ok;`)) === true);
  await evalJson(`import('/lib/edit/build.js').then((m) => (m.setBuildMode(true), true))`);
  check("(setup) build mode opens", await waitFor(`document.body.classList.contains('build-mode')`));
  return { ENGINE, ME, WORLD, CRATE, NODE, NAMES, cdp, evalJson, cleanup, die, BASE, check, tally, entries, MY, myActs, disk, waitFor,
    cardArmed, waitDisk, key, page, bob, bobReq, bobDrags, caughtUp };
}
