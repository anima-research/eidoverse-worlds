// test/labs/mod-server-mutants.lab.ts — the server half of roles + moderation (research roles S4), proven by
// mutation: each server-side gate is removed in a copy of the tree, identity-check runs there, and the cases the row
// names (RS, GG, AG) must go red (others may go red too, and are printed: a mutant that breaks everything shows as one). A no-op
// control must leave every case green; --group I/N runs every Nth mutant (and the control), for splitting a run. Not covered here: releasing a gone person's SFU mute (server.ts sanctionSweep)
// matters only while OTHER people's real voice legs keep the world's SFU state alive; these sockets hold no WebRTC leg.
// A lab, not a gate row: 29 of 29 right on 12-06, but each mutant copies the tree and runs all of identity-check, about
// 15 min at load ~40 (and identity-check's load flakes can turn even the control red under the 16-shard gate). Run it by
// hand when server/ moderation, access or account-age code changes; its anchors stay checked by the gate's
// mutant-anchors-check, so a moved line can't kill a mutant unseen.
//   usage: BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/labs/mod-server-mutants.lab.ts [--only <substring>] [--group I/N]
// @ts-nocheck
import fs from "node:fs";
import path from "node:path";
import { ENGINE, scratch, linkInto, readLF } from "../gate/common.ts";

const M: [string, string, string | string[][], string, string[]][] = [
  ["your-rights from the authority", "server/server.ts", "const e = w.log.rightsOf(c.actorId); const m =", "const e = { role: w.log.roleOf(c.actorId), name: \"\", rank: 0, permissions: [] as string[] }; const m =", ["RS1"]],
  ["voice-moderate names a present identity", "server/server.ts", "const target = typeof msg.actorId === \"string\" ? msg.actorId : [...w.clients].find((t) => t.id === String(msg.id ?? \"\") && (t.surface ?? \"world\") === \"world\" && !t.spectator)?.actorId;", "const target = String(msg.id ?? \"\");", ["RS2"]],
  ["a voice mute is applied at the SFU", "server/server.ts", "try { setSfuModeratorMute(w.name, c.id, voice); }", "try { void 0; }", ["RS2"]],
  ["a rejoining identity is muted again (join, relay-credential mint and the 2 s sweep each re-apply it: all three removed)", "server/server.ts", [["if (w.log) sanctionSweep(w);", "if (false) sanctionSweep(w);"], ["primary.sfuMuted = undefined;\n            if (c.world.log) sanctionSweep(c.world);", "primary.sfuMuted = undefined;\n            if (false) sanctionSweep(c.world);"], ["registerSystem({ name: \"sanctions\", everyMs: 2000,", "void ({ name: \"sanctions\", everyMs: 2000,"]], "", ["RS2"]],
  ["a kick names no length", "shared/protocol/authority/moderation.js", "if (a.minutes !== undefined) refuse(\"shape\", \"a kick has no length", "if (false) refuse(\"shape\", \"a kick has no length", ["RS3"]],
  ["no backscroll on join", "server/server.ts", "return { recentChat: [], chatTotal:", "return { recentChat: w.state.recentChat ?? [], chatTotal:", ["RS10"]],
  ["a warning reaches its person", "server/request-wire.ts", "const notice = verb === \"warn\" ?", "const notice = false ?", ["RS5"]],
  ["mod-state badges", "server/server.ts", "if (w.modStateKey !== key) {", "if (false) {", ["RS5"]],
  ["access: listed", "shared/protocol/access.js", "join === \"listed\" && !listedIn(worldComp, who.actor, now) ?", "false ?", ["RS6"]],
  ["access: the moderator bypass", "server/access.ts", "(listed && (isOwner(eff) || MOD_POWERS.some(", "(false && (isOwner(eff) || MOD_POWERS.some(", ["RS6"]],
  // the independent review (10-07)
  // whisper removed (R 10-18): the door's refusal and the authority's
  ["the removed whisper message says so", "server/messages.ts", "refused: { code: \"removed\",", "refused: { code: \"unknown\",", ["RS8"]],
  ["a whisper request is refused as removed", "shared/protocol/authority.js", "if (!h && Object.hasOwn(REMOVED_VERBS, verb)) refuse(\"removed\"", "if (false) refuse(\"removed\"", ["RS8"]],
  // speech is arrival-only (R 10-18)
  ["the history message has an arrival floor", "server/messages.ts", "floor: c.world.sayFloorFor(c),", "floor: null,", ["RS10"]],
  ["the authority's history has an arrival floor", "shared/protocol/authority/reads.js", "const floor = typeof w.sayFloor === \"function\" ? w.sayFloor(actor) : null;", "const floor = null;", ["RS10"]],
  ["a moderator is not an admin", "server/world.ts", "isAdmin(c: Client): boolean { return !!c.actorId && this.log.may(c.actorId, \"readChat\"); }", "isAdmin(c: Client): boolean { return !!c.actorId && [\"owner\", \"moderator\"].includes(this.log.roleOf(c.actorId)); }", ["RS10", "RS10b"]],
  ["an owner reads the master log", "server/world.ts", "if (this.isAdmin(c)) return null; if (Number.isInteger", "if (false) return null; if (Number.isInteger", ["RS10"]],
  // RETIRED 10-20: "presence messages from a role-less (none) person are dropped" — RS9's ghost half tested it; no row does now (BUG-HUNT gap)
  ["the ban list is for moderation holders", "server/messages.ts", "if (!e || !(isOwner(e) ||", "if (false && !(isOwner(e) ||", ["RS9"]],
  ["a guest's ban names its address", "server/request-wire.ts", "if (r?.ok && verb === \"ban\" && typeof args.who === \"string\") for (const t of w.clients)", "if (false) for (const t of w.clients)", ["RS9"]],
  ["a guest's kick names no address", "server/request-wire.ts", "if (r?.ok && verb === \"ban\" && typeof args.who === \"string\") for (const t of w.clients)", "if (r?.ok && typeof args.who === \"string\") for (const t of w.clients)", ["RS9"]],
  ["reset is the most senior owner's", "server/request-wire.ts", "if (w.log.seniorOwner() !== actorOf(c)) return err(", "if (false) return err(", ["RS7"]],
  // a guest's mute by address; minimum account age (R 10-07)
  ["a guest's sanction is carried to the next guest at join", "server/server.ts", "for (const s of addrSanctionsFor(w.name, c.addr)) {", "for (const s of [] as any[]) {", ["GG1", "GG5"]],
  ["a guest's mute is filed against the address", "server/request-wire.ts", "for (const addr of addrs) unsaved ??= fileAddrSanction(", "for (const addr of [] as string[]) unsaved ??= fileAddrSanction(", ["GG1", "GG5"]],
  ["the voice control's mute files it too", "server/server.ts", "guestSanctionByAddress(w, actorIdOf(c), c.id, muted ?", "void (w, actorIdOf(c), c.id, muted ?", ["GG5"]],
  ["unmute lifts the address record", "server/request-wire.ts", "if (verb.startsWith(\"un\")) return liftAddrSanction(kind, w.name, who, addrs[0]);", "if (verb.startsWith(\"un\")) return null;", ["GG2", "GG5"]],
  ["access: minimum account age", "server/access.ts", "accountAgeRefusal({ world: info.name, minDays: acc.minAccountDays,", "accountAgeRefusal({ world: info.name, minDays: 0 && acc.minAccountDays,", ["AG3", "AG4"]],
  ["minAccountDays: a guest is refused", "server/account-age.ts", "if (anonymous || !account) return rule;", "if (false) return rule;", ["AG2", "AG4"]],
  ["minAccountDays: agents are exempt", "server/account-age.ts", "if (/^(agent:|aid1:|local:)/.test(account)) return null;", "", ["AG2", "AG4"]],
  ["minAccountDays: 0–365", "shared/protocol/component-spec.js", "minAccountDays: { min: 0, max: 365 }", "minAccountDays: { min: -9999 }", ["AG5"]],
  ["CONTROL (no-op)", "server/access.ts", "export function visibleTo(info: WorldAccessInfo | null, who: Who | null, now = Date.now()): boolean {", "export function visibleTo(info: WorldAccessInfo | null, who: Who | null, now = Date.now()): boolean { void 0;", []],
];
const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : null;
const g = process.argv.includes("--group") ? /^(\d+)\/(\d+)$/.exec(process.argv[process.argv.indexOf("--group") + 1] ?? "") : null;
if (process.argv.includes("--group") && !(g && +g[1] >= 1 && +g[1] <= +g[2])) { console.log("FAIL --group takes I/N, 1 ≤ I ≤ N"); process.exit(1); }
// an --only that names no mutant ran nothing: say so and fail, not '0 wrong'
if (only && !M.some(([name]) => name.includes(only))) { console.log(`FAIL --only ${only}: no mutant's name contains it`); process.exit(1); }
let bad = 0;
for (const [k, [name, file, find, repl, want]] of M.entries()) {
  if (only && !name.includes(only)) continue;
  if (g && want.length && k % +g[2] !== +g[1] - 1) continue;   // every piece runs the control
  const d = scratch("msmut");
  for (const sub of ["shared", "server", "tools", "test", "defs", "client", "mcpl", "assets"]) if (fs.existsSync(path.join(ENGINE, sub)))
    fs.cpSync(path.join(ENGINE, sub), path.join(d, sub), { recursive: true, filter: (p) => !p.includes("node_modules") });
  for (const f of ["package.json", "tsconfig.json", "bunfig.toml"]) if (fs.existsSync(path.join(ENGINE, f))) fs.copyFileSync(path.join(ENGINE, f), path.join(d, f));
  linkInto(fs.realpathSync(path.join(ENGINE, "node_modules")), path.join(d, "node_modules"));
  // a row's find may be a list of [find, repl] pairs, applied in order (one gate with several paths)
  const pairs = Array.isArray(find) ? find : [[find, repl]];
  const f = path.join(d, file); let src = readLF(f), miss = "";
  for (const [a, b] of pairs) { if (src.split(a).length !== 2) { miss = a; break; } src = src.replace(a, b); }
  if (miss) { bad++; console.log(`FAIL mutant '${name}': text not found exactly once in ${file}: ${miss.slice(0, 60)}`); continue; }
  fs.writeFileSync(f, src);
  const r = Bun.spawnSync(["bun", path.join(d, "test/protocol/identity-check.ts")], { cwd: d, env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } });
  const out = r.stdout.toString() + r.stderr.toString();
  const reds = [...new Set([...out.matchAll(/^\s*FAIL (\S+)/gm)].map((m) => m[1]))];
  // the named cases must go red; others may too (a gate can be covered twice), and are printed so a mutant that breaks
  // everything shows as one
  const good = want.length ? want.every((c) => reds.includes(c)) : r.exitCode === 0;
  if (!good) bad++;
  console.log(`${good ? "ok  " : "FAIL"} mutant '${name}' → red: ${reds.join(",") || "(none)"} (want ${want.join(",") || "none"})`);
}
console.log(`[modserver-mutants] ${bad} wrong`); process.exit(bad ? 1 : 0);
