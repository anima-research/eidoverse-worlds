// The units in deploy/ against what makes their box: deploy/eidoverse.sysusers (the user) and deploy/eidoverse.tmpfiles
// (/etc/eidoverse), and deploy-vps.sh's reading of the units. Neon #362 r1 1: an env file a unit requires that no step
// made booted nothing, and one sudoedit made was 0644, a secret readable by anyone. Here every file a unit reads from
// /etc/eidoverse has a tmpfiles line at its mode, so no install step has to remember it.
//   bun test/server/deploy-units-test.ts
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { suite } from "../gate/suite.ts";

const { check, na, done } = suite("deploy-units");
const deploy = path.join(import.meta.dir, "../../deploy");
const read = (f: string) => fs.readFileSync(path.join(deploy, f), "utf8");
const units = fs.readdirSync(deploy).filter((f) => /\.service(\.template)?$/.test(f)).sort();
const lines = (text: string) => text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));

// tmpfiles.d lines: type path mode user group age argument
const tmpfiles = new Map(lines(read("eidoverse.tmpfiles")).map((l) => { const [type, p, mode, user, group] = l.split(/\s+/); return [p, { type, mode, user, group }]; }));
// what each unit reads in /etc/eidoverse: its env files (systemd reads them, as root) and the paths its Environment= names
// (the unit reads those itself, as its user)
const secrets = new Set<string>(), shared = new Set<string>(), users = new Set<string>();
for (const u of units) for (const l of lines(read(u))) {
  const [key, value = ""] = l.split(/=(.*)/s);
  if (key === "EnvironmentFile") secrets.add(value.replace(/^-/, ""));
  if (key === "Environment") for (const kv of value.split(/\s+/)) { const v = kv.split(/=(.*)/s)[1] ?? ""; if (v.startsWith("/etc/eidoverse/")) shared.add(v); }
  if (key === "User" || key === "Group") users.add(value);
}
check("D1 setup: the units name env files and shared files in /etc/eidoverse, and a user", secrets.size >= 3 && shared.size >= 1 && users.size >= 1, { secrets: [...secrets], shared: [...shared], users: [...users] });
const dir = tmpfiles.get("/etc/eidoverse");
check("D2 /etc/eidoverse is a tmpfiles directory, root's, group eidoverse, 0750: the units pass through it, nobody else lists it",
  dir?.type === "d" && dir.mode === "0750" && dir.user === "root" && dir.group === "eidoverse", dir);
const wrong = (want: object) => (p: string) => { const t = tmpfiles.get(p); return JSON.stringify(t && { type: t.type, mode: t.mode, user: t.user, group: t.group }) !== JSON.stringify(want) ? `${p}: ${JSON.stringify(t ?? "no line")}` : null; };
const badSecrets = [...secrets].map(wrong({ type: "f", mode: "0600", user: "root", group: "root" })).filter(Boolean);
check("D3 every env file a unit names (required or \"-\") is made by a tmpfiles f line, root's, 0600, so no install step can leave it absent or world-readable",
  badSecrets.length === 0, badSecrets);
const badShared = [...shared].map(wrong({ type: "f", mode: "0640", user: "root", group: "eidoverse" })).filter(Boolean);
check("D4 every /etc/eidoverse file a unit reads itself (the agents' tokens) is made by a tmpfiles f line, root's, group eidoverse, 0640",
  badShared.length === 0, badShared);
const declared = new Set(lines(read("eidoverse.sysusers")).filter((l) => l.startsWith("u ")).map((l) => l.split(/\s+/)[1]));
check("D5 every User= and Group= of a unit is a user deploy/eidoverse.sysusers makes (with its own group)",
  [...users].every((u) => declared.has(u)), { users: [...users], declared: [...declared] });

// deploy-vps.sh's own reading of a unit: the env files a new unit version requires before the reset
const dv = read("deploy-vps.sh");
const fn = dv.match(/^envfiles\(\) \{.*\}$/m)?.[0];
if (process.platform === "win32") na("D6 deploy-vps.sh's required env files", "bash and sed");
else if (!fn) check("D6 deploy-vps.sh defines envfiles()", false);
else {
  const unit = "[Service]\nEnvironment=X=1\nEnvironmentFile=/etc/eidoverse/a.env\nEnvironmentFile=-/etc/eidoverse/b.env\n";
  const got = spawnSync("bash", ["-c", `${fn}\nenvfiles`], { input: unit, encoding: "utf8" }).stdout.trim();
  check("D6 deploy-vps.sh requires a unit's EnvironmentFile=<path>, never an optional -<path> (systemd skips one that is absent)", got === "/etc/eidoverse/a.env", got);
}
done();
