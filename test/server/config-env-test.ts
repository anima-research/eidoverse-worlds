// bun test/server/config-env-test.ts — env numbers are validated (server/limits.ts envNumber, config.ts and limits.ts read it): unset → the fallback, silently;
// not a number or outside the variable's range → the fallback with a `NAME="v" is not valid` warning; in range → taken.
// One generated table: each variable × [unset, "abc", "-1", its floor (and just under it), its cap and cap+1, a middle].
// Then the budget's cgroup limit (cgroupMemoryMax), and the units in deploy/ against the files that declare their box.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// [name, key, fallback (null: machine-derived), scale, floor, floor taken?, cap?, middle]; the _SEC vars are ×1000
const VARS: [string, string, number | null, number, number, boolean, number | undefined, number][] = [
  ["OPT_MEM_BUDGET_MB", "b", null, 1, 0, true, undefined, 512],          // 0 = no gate, documented
  ["OPT_COST_FACTOR", "f", 48, 1, 0, false, undefined, 12],
  ["SCREENSHOT_TIMEOUT_SEC", "s", 12, 1000, 0, false, 225, 60],
  ["SCREENSHOT_SWEEP_GRACE_SEC", "g", 30, 1000, 0, true, 600, 120],
  ["SCREENSHOT_SWEEP_EVERY_SEC", "e", 15, 1000, 1, true, 3600, 30],            // never 0: a busy-looping timer
  ["PORT", "p", 8940, 1, 0, true, 65535, 8950],                       // 0 = an ephemeral port, as main read it
  ["UPLOAD_CAP_MB", "u", 100, 1_000_000, 0, true, undefined, 50],     // 0 taken, as main took it
  ["IMAGE_CAP_MB", "i", 32, 1_000_000, 0, true, undefined, 4],
  ["ACT_RATE", "a", 600, 1, 0, false, undefined, 90],                    // the authority's act rate as a real server injects it (RATE_POLICY): never 0
  ["RATE_KIB", "k", 2048, 1024, 0, false, undefined, 512],                // …and its byte budget, in bytes
  ["MSG_RATE", "m", 60, 1, 1, true, undefined, 120],                    // NaN or 0 refused every message (main took both): the floor is 1 a second
  ["EW_ID_LEN", "l", 64, 1, 0, true, undefined, 32],                     // limits.ts's table: "" read as 0
  ["CLIENTLOG_IP_PER_10MIN", "c", 30, 1, 0, true, undefined, 60],         // 0 = no rail; "" read as 0 turned it off
  ["OPT_CHILD_TIMEOUT_MS", "t", 1_800_000, 1, 0, true, undefined, 1500], // 0 = never kill; NaN never armed the killer
  ["OPT_STOP_GRACE_MS", "q", 3000, 1, 0, true, undefined, 200],          // after the timeout closes the pipe; 0 = SIGKILL at once
  ["EIDO_METER_SCALE", "r", 1, 1, 1, true, undefined, 2],                // Infinity never refused a read (#391)
  ["SCRIPT_WALL_MS", "x", 300, 1, 1, true, undefined, 1000],            // a script's wall backstop is the operator's (ruling 1, 12-16)
];
// [raw, taken?] per variable; "" is unset
const cases = VARS.map(([, , , , min, minOk, max, mid]): [string, boolean][] => [["", false], ["abc", false], ["-1", false], ["Infinity", false], [String(min), minOk],
  ...(minOk && min > 0 ? [[String(min - 1), false]] : []), ...(max !== undefined ? [[String(max), true], [String(max + 1), false]] : []), [String(mid), true]] as [string, boolean][]);
const read = (env: Record<string, string>) => {
  const r = spawnSync(process.execPath, ["-e", 'import { OPT_MEM_BUDGET_MB, OPT_COST_FACTOR, SCREENSHOT_TIMEOUT_MS, SCREENSHOT_SWEEP_GRACE_MS, SCREENSHOT_SWEEP_EVERY_MS, PORT, UPLOAD_CAP, IMAGE_CAP, MSG_RATE, RATE_POLICY, optChildTimeoutMs, optStopGraceMs } from "./server/config.ts"; import { LIMITS } from "./server/limits.ts"; import { LIMITS as CL } from "./server/clientlog.ts"; import { READ } from "./server/readmeter.ts"; import { WORK_BUDGET } from "./shared/protocol/authority.js"; import { WorldLog } from "./server/worldlog.ts"; import * as CF from "./server/config.ts"; import * as RW from "./server/requestwire.ts"; const live = new WorldLog("config-env").live; console.log(JSON.stringify({ r: READ.ms / 1500, w: live.workClockMs / WORK_BUDGET.ms, x: CF.SCRIPT_WALL_MS, sw: live.scriptWallMs, rms: READ.ms, bms: RW.BUSY?.ms, b: OPT_MEM_BUDGET_MB, f: OPT_COST_FACTOR, s: SCREENSHOT_TIMEOUT_MS, g: SCREENSHOT_SWEEP_GRACE_MS, e: SCREENSHOT_SWEEP_EVERY_MS, p: PORT, u: UPLOAD_CAP, i: IMAGE_CAP, a: RATE_POLICY.n, k: RATE_POLICY.bytes, m: MSG_RATE, l: LIMITS.ID_LEN, t: optChildTimeoutMs(), q: optStopGraceMs(), c: CL.ipPer10Min }))'],
    { env: { ...process.env, WORLDS_DIR: process.env.WORLDS_DIR ?? "/tmp/config-env-test-worlds", ...env }, encoding: "utf8", cwd: import.meta.dir + "/../.." });
  return { v: JSON.parse(r.stdout.trim().split("\n").pop() ?? "") as Record<string, number>, warn: r.stderr + r.stdout };
};
let fail = 0, rows = 0, budgetDefault = NaN;
// one child per scenario sets every variable at once: the i-th case of each (a variable with fewer cases is unset)
for (let i = 0; i < Math.max(...cases.map((c) => c.length)); i++) {
  const got = read(Object.fromEntries(VARS.map(([name], j) => [name, cases[j][i]?.[0] ?? ""])));
  if (i === 0) budgetDefault = got.v.b;
  rows++; if (got.v.w !== got.v.r) { fail++; console.error(`FAIL a served world's work clock (WorldLog → openLive) scales with EIDO_METER_SCALE: got ×${got.v.w}, the read meter ×${got.v.r}`); }
  VARS.forEach(([name, key, fallback, scale], j) => {
    const [raw, taken] = cases[j][i] ?? ["", false]; rows++;
    const want = taken ? Number(raw) * scale : (fallback ?? budgetDefault) * scale, wantWarn = raw !== "" && !taken;
    const warned = got.warn.includes(`${name}=${JSON.stringify(raw)} is not valid`), named = got.warn.includes(`${name}=`);
    if (got.v[key] !== want || (wantWarn ? !warned : named)) { fail++; console.error(`FAIL ${name}=${JSON.stringify(raw)}: got ${got.v[key]}, want ${want}; warning ${named ? "given" : "none"}, want ${wantWarn ? "one" : "none"}`); }
  });
}
// EIDO_METER_SCALE scales a served world's script wall backstop too, and never lifts a per-connection time cap past its 10 s window (Carbon 12-16)
{ const got = read({ EIDO_METER_SCALE: "5", SCRIPT_WALL_MS: "400" }); rows++;
  if (got.v.sw !== 2000 || got.v.rms !== 7500 || got.v.bms !== 8000) { fail++; console.error(`FAIL EIDO_METER_SCALE=5: script wall ${got.v.sw} (want 2000), read cap ${got.v.rms} (want 7500), busy cap ${got.v.bms} (want 8000, under the window)`); } }
// a count (limits.ts LIMITS, clientlog.ts) is a whole number: a fraction falls back with the warning (EW_PAGE_MAX=1.5 left every page unbounded)
{ const got = read({ EW_ID_LEN: "1.5", CLIENTLOG_IP_PER_10MIN: "0.5" }); rows++;
  if (got.v.l !== 64 || got.v.c !== 30 || !got.warn.includes('EW_ID_LEN="1.5" is not valid') || !got.warn.includes('CLIENTLOG_IP_PER_10MIN="0.5" is not valid')) { fail++; console.error(`FAIL a fractional count: got l=${got.v.l} c=${got.v.c}, want 64 and 30 with warnings`); } }
// the screenshot settings' old SNAP_* names (shared/shims.js) are still read, each said once with its new name; the new name wins when both are set
{ const got = read({ SNAP_TIMEOUT_SEC: "60", SNAP_SWEEP_GRACE_SEC: "120", SNAP_SWEEP_EVERY_SEC: "30" }); rows++;
  const said = ["TIMEOUT", "SWEEP_GRACE", "SWEEP_EVERY"].every((k) => got.warn.split(`[shim] SNAP_${k}_SEC is the old name of SCREENSHOT_${k}_SEC`).length === 2);
  if (got.v.s !== 60_000 || got.v.g !== 120_000 || got.v.e !== 30_000 || !said) { fail++; console.error(`FAIL the old SNAP_* names: got s=${got.v.s} g=${got.v.g} e=${got.v.e}, want 60000 120000 30000, each named once: ${got.warn}`); } }
{ const got = read({ SNAP_TIMEOUT_SEC: "60", SCREENSHOT_TIMEOUT_SEC: "20" }); rows++;
  if (got.v.s !== 20_000 || got.warn.includes("[shim]")) { fail++; console.error(`FAIL both names set: got s=${got.v.s}, want 20000 and no shim line: ${got.warn}`); } }
// the budget's own default is machine-derived (half the usable memory): finite, never negative
if (!(Number.isFinite(budgetDefault) && budgetDefault >= 0)) { fail++; console.error(`FAIL OPT_MEM_BUDGET_MB default ${budgetDefault}`); }
// …and its "usable" is the tightest memory.max on this process's own cgroup path: a systemd MemoryMax= is the unit's file, not the root's
{ process.env.WORLDS_DIR ??= "/tmp/config-env-test-worlds";
  const { cgroupMemoryMax } = await import("../../server/config.ts");
  const fake = (files: Record<string, string>) => (p: string) => { if (p in files) return files[p]; throw new Error("ENOENT"); };
  const unit = "0::/system.slice/eidoverse.service\n";
  const got = {
    unit: cgroupMemoryMax(fake({ "/proc/self/cgroup": unit, "/sys/fs/cgroup/system.slice/eidoverse.service/memory.max": "4294967296\n", "/sys/fs/cgroup/memory.max": "max\n" })),
    slice: cgroupMemoryMax(fake({ "/proc/self/cgroup": unit, "/sys/fs/cgroup/system.slice/eidoverse.service/memory.max": "max\n", "/sys/fs/cgroup/system.slice/memory.max": "2147483648\n" })),
    container: cgroupMemoryMax(fake({ "/proc/self/cgroup": "0::/\n", "/sys/fs/cgroup/memory.max": "1073741824\n" })),
    both: cgroupMemoryMax(fake({ "/proc/self/cgroup": unit, "/sys/fs/cgroup/system.slice/eidoverse.service/memory.max": "4294967296\n", "/sys/fs/cgroup/system.slice/memory.max": "2147483648\n" })),
    none: cgroupMemoryMax(fake({ "/proc/self/cgroup": unit })),
    v1: cgroupMemoryMax(fake({})),
    v1lines: cgroupMemoryMax(fake({ "/proc/self/cgroup": "12:memory:/some/group\n1:name=systemd:/some/group\n", "/sys/fs/cgroup/some/group/memory.max": "1073741824\n" })),
  };
  rows++;
  if (got.unit !== 4294967296 || got.slice !== 2147483648 || got.container !== 1073741824 || got.both !== 2147483648 || got.none !== 0 || got.v1 !== 0 || got.v1lines !== 0) { fail++; console.error(`FAIL cgroupMemoryMax ${JSON.stringify(got)}`); } }
// every file a unit in deploy/ reads from /etc/eidoverse has a deploy/eidoverse.tmpfiles line at its mode (an env file
// left absent stops the unit; one made by sudoedit is 0644), and every User=/Group= a deploy/eidoverse.sysusers line.
// A .service deploy-vps.sh installs names its env files with "-": the old script, on a box not yet moved, refuses that.
{ const deploy = new URL("../../deploy/", import.meta.url), read = (f: string) => readFileSync(new URL(f, deploy), "utf8");
  const lines = (t: string) => t.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  const tmpfiles = new Map(lines(read("eidoverse.tmpfiles")).map((l) => { const [type, p, mode, user, group] = l.split(/\s+/); return [p, `${type} ${mode} ${user} ${group}`]; }));
  const want = new Map([["/etc/eidoverse", "d 0750 root eidoverse"]]), users = new Set<string>(), unprefixed: string[] = [];
  for (const u of readdirSync(deploy).filter((f) => /\.service(\.template)?$/.test(f))) for (const l of lines(read(u))) {
    const [k, v = ""] = l.split(/=(.*)/s).map((x) => x.trim());   // systemd takes "Key = value" too
    if (k === "EnvironmentFile") { want.set(v.replace(/^-/, ""), "f 0600 root root"); if (u.endsWith(".service") && !v.startsWith("-")) unprefixed.push(`${u}: ${v}`); }
    if (k === "Environment") for (const kv of v.split(/\s+/)) { const p = kv.split(/=(.*)/s)[1] ?? ""; if (p.startsWith("/etc/eidoverse/")) want.set(p, "f 0640 root eidoverse"); }
    if (k === "User" || k === "Group") users.add(v);
  }
  const declared = new Set(lines(read("eidoverse.sysusers")).filter((l) => l.startsWith("u ")).map((l) => l.split(/\s+/)[1]));
  const wrong = [...want].filter(([p, w]) => tmpfiles.get(p) !== w).map(([p, w]) => `${p}: want "${w}", tmpfiles has "${tmpfiles.get(p) ?? "no line"}"`)
    .concat([...users].filter((u) => !declared.has(u)).map((u) => `User/Group=${u}: no sysusers line`))
    .concat(unprefixed.map((e) => `${e}: no "-", so the old deploy-vps.sh would install it on a box not yet moved`));
  rows += 2;
  if (want.size < 5 || !users.size) { fail++; console.error(`FAIL deploy units: too little found to check: ${JSON.stringify({ want: [...want.keys()], users: [...users] })}`); }
  if (wrong.length) { fail++; console.error(`FAIL deploy units: ${wrong.join("; ")}`); }
  // #41: all three join-token-consuming units read /etc/eidoverse/join-token.env before their own per-unit .env
  const joinTokenMissing: string[] = [];
  for (const u of ["eidoverse.service.template", "eidoverse-mcpl.service.template", "eido-chatbridge.service"]) {
    const envFiles = lines(read(u)).filter((l) => /^EnvironmentFile\s*=/.test(l)).map((l) => l.split(/=(.*)/s)[1].trim());
    if (envFiles[0] !== "-/etc/eidoverse/join-token.env") joinTokenMissing.push(`${u}: first EnvironmentFile is ${envFiles[0] ?? "none"}`);
  }
  rows++;
  if (joinTokenMissing.length) { fail++; console.error(`FAIL deploy join-token.env order: ${joinTokenMissing.join("; ")}`); }
  // #41: deploy-vps.sh's check_join_tokens refuses mismatched or empty-override join tokens by hash only, never printing secrets
  if (process.platform !== "win32") {
    const dv = read("deploy-vps.sh");
    const fnMatch = dv.match(/check_join_tokens\(\) \{[\s\S]*?\n\}/);
    rows++;
    if (!fnMatch) { fail++; console.error("FAIL deploy-vps.sh missing check_join_tokens()"); }
    else {
      const dir = mkdtempSync(join(tmpdir(), "eido-join-tok-"));
      const runCase = (files: Record<string, string>) => {
        for (const f of readdirSync(dir)) rmSync(join(dir, f));
        for (const [k, v] of Object.entries(files)) writeFileSync(join(dir, k), v);
        const p = Bun.spawnSync(["bash", "-euo", "pipefail", "-c", `${fnMatch[0]}\ncheck_join_tokens "$1"`, "_", dir], { stdout: "pipe", stderr: "pipe" });
        return { code: p.exitCode, out: p.stdout.toString() + p.stderr.toString() };
      };
      try {
        const S1 = "super-secret-join-tok-alpha", S2 = "stale-secret-join-tok-beta";
        const okSingle = runCase({ "join-token.env": `JOIN_TOKEN=${S1}\n`, "eidoverse.env": "HN_NATIVE_ORIGIN=https://x\n", "eidoverse-mcpl.env": "" });
        const okCompat = runCase({ "join-token.env": `JOIN_TOKEN = "${S1}"\n`, "eidoverse-mcpl.env": `WORLD_TOKEN = ${S1}\n` });
        const okOpen = runCase({ "join-token.env": "", "eidoverse.env": "PORT=8940\n" });
        const badDrift = runCase({ "join-token.env": `JOIN_TOKEN=${S1}\n`, "eidoverse-mcpl.env": `WORLD_TOKEN = ${S2}\n` });
        const badEmpty = runCase({ "join-token.env": `JOIN_TOKEN=${S1}\n`, "eidoverse-mcpl.env": "WORLD_TOKEN =\n" });
        const badLegacy = runCase({ "eidoverse.env": `JOIN_TOKEN=${S1}\n`, "eidoverse-mcpl.env": `WORLD_TOKEN=${S2}\n` });
        const leaked = [badDrift.out, badEmpty.out, badLegacy.out].some((t) => t.includes(S1) || t.includes(S2));
        if (okSingle.code !== 0 || okCompat.code !== 0 || okOpen.code !== 0
          || badDrift.code === 0 || badEmpty.code === 0 || badLegacy.code === 0
          || !/join-token\.env:JOIN_TOKEN \(sha256:[0-9a-f]{12}\) != eidoverse-mcpl\.env:WORLD_TOKEN \(sha256:[0-9a-f]{12}\)/.test(badDrift.out)
          || !/sha256:empty/.test(badEmpty.out) || leaked) {
          fail++; console.error(`FAIL check_join_tokens: ${JSON.stringify({ okSingle, okCompat, okOpen, badDrift, badEmpty, badLegacy, leaked })}`);
        }
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }
  } }
if (fail) process.exit(1);
console.log(`config-env: ${rows} rows ok`);
