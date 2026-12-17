// gate: needs=python3
// test/protocol/drop-refusals-check.ts — tools/drop-refusals.ts on a world the authority wrote before 2026-12-16, when it
// still appended each refused write as a request entry {argNames, refused: {code}} (R 12-16: "stop appending refusals").
//   bun test/protocol/drop-refusals-check.ts
// Rows:
//   DR1 a log holding three refused requests is rewritten without them: what is left reads ok, its chain verifies under
//       the world's sequencer key, it folds to the same world, and every reference to a seq still names the entry it named
//       (a change's cause, an undo's undoes, a redaction's target); the original is kept beside it
// @ts-nocheck
import fs from "node:fs";
import path from "node:path";
import { ENGINE, scratch } from "../gate/common.ts";
import { openLive } from "../harness/labhost.ts";
import { request } from "../../shared/protocol/authority.js";
import { readLog, redactionsIn } from "../../shared/protocol/fold.js";
import { suite } from "../gate/suite.ts";

const TOOL = process.env.DROP_REFUSALS_TOOL ?? path.join(ENGINE, "tools/drop-refusals.ts");
const { ok, done } = suite("drop-refusals-check", { cap: 600 });

/** A world as the authority left one before 12-16: founded by ann, then acts, a say, an undo and a redaction, with a
 *  refused request (the legacy shape) between each. */
function oldWorld(root: string, name: string) {
  const W = path.join(root, "worlds"); let T = 1800000000000;
  const w: any = openLive(path.join(W, name), name, { now: () => (T += 1000), custodyFile: path.join(W, ".custody.json") });
  const r = request(w, "ann", "create-world", { title: name }); if (!r.ok) throw new Error(JSON.stringify(r));
  const f = path.join(W, name, "world.jsonl"); const L = readLog(fs.readFileSync(f, "utf8")); const world = L[1].world; let ts = T;
  const add = (e: any) => { L.push({ world, ts: (ts += 1000), ...e }); return L.length - 1; };
  const refused = (actor: string, code: string) => add({ kind: "request", actor, verb: "set", body: { argNames: ["component", "id", "value"], refused: { code } } });
  const about = (text: string) => ({ id: "@world", comp: "about", value: { name, text } });
  const a1 = add({ kind: "request", actor: "ann", verb: "set", body: { args: { id: "@world", component: "about", value: { name, text: "one" } } } });
  add({ kind: "change", actor: "ann", cause: a1, op: "set", body: about("one") });
  refused("vic", "rights");
  const a2 = add({ kind: "request", actor: "ann", verb: "set", body: { args: { id: "@world", component: "about", value: { name, text: "two" } } } });
  add({ kind: "change", actor: "ann", cause: a2, op: "set", body: about("two") });
  refused("vic", "locked");
  const say = add({ kind: "say", actor: "ann", body: { text: "hello" } });
  refused("vic", "not-found");
  const u = add({ kind: "request", actor: "ann", verb: "undo", body: { args: { act: a2 }, undoes: a2 } });
  add({ kind: "change", actor: "ann", cause: u, op: "set", body: about("one") });
  add({ kind: "redaction", actor: "system", body: { values: [{ seq: say }] } });
  fs.writeFileSync(f, L.map((e: any) => JSON.stringify(e)).join("\n") + "\n");
  return path.join(W, name);
}
const tool = (args: string[]) => { const r = Bun.spawnSync(["bun", TOOL, ...args], { cwd: ENGINE, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } });
  const out = r.stdout.toString() + r.stderr.toString(); let o: any = null; try { o = JSON.parse(out.trim().split("\n").filter((l) => l.startsWith("{")).at(-1)!); } catch {}
  return { code: r.exitCode, out, o }; };
const logOf = (d: string) => readLog(fs.readFileSync(path.join(d, "world.jsonl"), "utf8"));
/** What an entry is, without where it sits or its chain: two entries that name the same act agree on it. */
const what = (e: any) => JSON.stringify({ kind: e?.kind, actor: e?.actor, ts: e?.ts, verb: e?.verb, args: e?.body?.args ?? null, text: e?.body?.text ?? null });

{ const root = scratch("drop-refusals"); const dir = oldWorld(root, "dr1"); const before = logOf(dir);
  const t = tool([dir, "--apply"]); const after = logOf(dir);
  const refs: string[] = []; const bad: string[] = [];
  // six references: the founding change's cause and the three below it, an undo's undoes, a redaction's target
  const kept = before.filter((e: any) => !(e?.kind === "request" && e.body?.refused));
  kept.forEach((a: any, j: number) => { const b: any = after[j]; if (what(a) !== what(b)) bad.push(`entry ${j}: ${what(a)} became ${what(b)}`);
    const pair = (x: unknown, y: unknown, where: string) => { if (x === undefined) return; refs.push(where); if (what(before[x as number]) !== what(after[y as number])) bad.push(`${where}: ${what(before[x as number])} became ${what(after[y as number])}`); };
    pair(a.cause, b?.cause, `entry ${j} cause`); pair(a.body?.undoes, b?.body?.undoes, `entry ${j} undoes`);
  });
  // redaction targets as the fold reads them (fold.js redactionsIn, the one parser): "target:index" → the redaction's seq
  const was = [...redactionsIn(before).entries()], now = [...redactionsIn(after).entries()];
  was.forEach(([k, r], i) => { const [t] = k.split(":"); const [k2, r2] = now[i] ?? []; refs.push(`redaction ${r} target`);
    if (what(before[+t]) !== what(after[+String(k2).split(":")[0]]) || what(before[r]) !== what(after[r2 as number])) bad.push(`redaction ${r} of ${k} became ${r2} of ${k2}`); });
  ok(t.code === 0 && t.o?.written === true && t.o?.dropped === 3 && t.o?.same === true && t.o?.chain === "ok" && t.o?.reader === "ok"
      && after.length === before.length - 3 && !after.some((e: any) => e?.body?.refused) && refs.length === 6 && !bad.length
      && fs.existsSync(path.join(dir, "world.jsonl.before-drop-refusals")),
    "DR1 a log holding three refused requests is rewritten without them: it reads ok, its chain verifies, it folds to the same world, and every cause, undoes and redaction target still names the entry it named; the original is kept beside it",
    { code: t.code, o: t.o, out: t.o ? undefined : t.out.slice(-400), lengths: [before.length, after.length], refs, bad: bad.slice(0, 4) }); }

done();
