import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = path.resolve(import.meta.dir, "..");
// a git that didn't run, was killed or overflowed the buffer (status null) is as fatal as one that failed: its stdout is partial
const git = (...a: string[]) => {
  const r = spawnSync("git", ["-C", ROOT, ...a], { encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.error || r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.error?.message ?? (r.signal ? `killed by ${r.signal}` : r.stderr)}`);
  return r.stdout;
};
const tracked = () => git("ls-files", "-z").split("\0").filter(Boolean);
const HISTORY = [/^docs\/history\//, /^spec\/history\//, /CHANGELOG[^/]*\.md$/];
const TEXT = /\.(md|ts|js|mjs|cjs|json|jsonl|sh|html|css|ya?ml|txt|toml)$/;
const CODE = /\.(ts|js|mjs|cjs|html)$/;
const specOf = (q: string, body: string) => new RegExp(String.raw`(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\bexport\s*\*\s*from\s*|\brequire\s*\(\s*|new\s+URL\s*\(\s*|import\.meta\.resolve\s*\(\s*)([${q}])(\.\.?\/${body})\2`, "g");
const SPEC = specOf(`'"`, String.raw`[^'"\n]*`), CHECK_SPEC = specOf("'\"`", String.raw`(?:(?!\2)[^\n])*`);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const exists = (p: string) => [""].concat(".ts", ".js", ".mjs").some((e) => fs.existsSync(path.join(ROOT, p + e)));
function base(f: string, bare: string): "file" | "page" | "root" | null {
  const at = (d: string) => path.posix.normalize(path.posix.join(d, bare)), inside = (p: string) => !p.startsWith("../");
  if (inside(at(path.posix.dirname(f))) && exists(at(path.posix.dirname(f)))) return "file";
  if (!f.startsWith("client/") && /^\.\/(lib|vendor)\//.test(bare) && exists(at("client"))) return "page";
  return !at(".").startsWith("../") && exists(at(".")) ? "root" : null;
}
const servedAt = (p: string) => p.startsWith("client/") ? p.slice("client".length) : p.startsWith("shared/") ? "/" + p : null;
const KNOWN = "tools/mv-module-unresolved.json";

const args = process.argv.slice(2);
if (args[0] === "--check") process.exit(check() ? 0 : 1);
if (!args.length || args.length % 2) { console.error("usage: mv-module.ts <from> <to> [<from> <to> …] | --check"); process.exit(2); }

const before = tracked(), have = new Set(before);
const move = new Map<string, string>(), dirMoves: [string, string][] = [];
for (let i = 0; i < args.length; i += 2) {
  const [from, to] = [args[i].replace(/\/$/, ""), args[i + 1].replace(/\/$/, "")];
  if (have.has(from)) { move.set(from, to); continue; }
  const under = before.filter((f) => f.startsWith(from + "/"));
  if (!under.length) throw new Error(`${from}: not a tracked file or directory`);
  dirMoves.push([from, to]); for (const f of under) move.set(f, to + f.slice(from.length));
}
const dest = new Map<string, string>();
for (const [from, to] of move) {
  if (have.has(to) || fs.existsSync(path.join(ROOT, to))) throw new Error(`${to} exists`);
  if (dest.has(to)) throw new Error(`${dest.get(to)} and ${from} both move to ${to}`);
  dest.set(to, from);
}
const served = (p: string) => p.startsWith("client/lib/") || p.startsWith("shared/") ? servedAt(p) : null;
const isFile = (p: string) => { try { return fs.statSync(path.join(ROOT, p)).isFile(); } catch { return false; } };
const moved = (p: string) => {
  if (move.has(p)) return move.get(p)!;
  for (const e of [".ts", ".js", ".mjs"]) { const to = move.get(p + e); if (to?.endsWith(e)) return to.slice(0, -e.length); }
  if (isFile(p)) return p;
  for (const [a, b] of dirMoves) if (p === a || p.startsWith(a + "/")) return b + p.slice(a.length);
  return p;
};
const newOf = (f: string) => move.get(f) ?? f;

const counts = { spec: 0, cite: 0, url: 0 }, touched = new Set<string>(), notes: string[] = [];
const out = new Map<string, string>();
for (const f of before) {
  if (!TEXT.test(f) || /(^|\/)node_modules\//.test(f)) continue;
  let src: string; try { src = fs.readFileSync(path.join(ROOT, f), "utf8"); } catch { continue; }
  let s = src;
  const nf = newOf(f);
  if (CODE.test(f)) s = s.replace(SPEC, (m, pre, q, spec, at) => {
    if (/^new/.test(pre) && !/^\s*,\s*import\.meta\.url/.test(src.slice(at + m.length))) return m;
    const [, bare, tail] = spec.match(/^([^?#]*)(.*)$/)!;
    if (base(f, bare) === "page" || base(f, bare) === "root") return m;
    const abs = path.posix.normalize(path.posix.join(path.posix.dirname(f), bare));
    const target = moved(abs);
    let ns = path.posix.relative(path.posix.dirname(nf), target) + (bare.endsWith("/") ? "/" : "");
    if (!ns.startsWith(".")) ns = "./" + ns;
    if (ns + tail === spec) return m;
    counts.spec++; touched.add(nf); return `${pre}${q}${ns}${tail}${q}`;
  });
  if (!HISTORY.some((h) => h.test(f))) {
    for (const [a, b] of move) {
      if (!s.includes(a.split("/").pop()!)) continue;
      const cite = new RegExp(`(?<![\\w-])${esc(a)}(?![\\w-])`, "g");
      s = s.replace(cite, () => { counts.cite++; touched.add(nf); return b; });
      const ua = served(a), ub = served(b);
      if (ua && ub) s = s.replace(new RegExp(`(?<![\\w.-])(\\.?)${esc(ua)}(?![\\w-])`, "g"), (m, dot) => { counts.url++; touched.add(nf); return dot + ub; });
    }
    for (const [a, b] of dirMoves) s = s.replace(new RegExp(`(?<![\\w-])${esc(a)}/`, "g"), (m, i) => {
      if (s.startsWith(b + "/", i)) return m;
      const cited = s.slice(i).match(/^[\w./-]+/)![0];
      if (!move.has(cited) && isFile(cited)) return m;
      counts.cite++; touched.add(nf); return b + "/";
    });
  }
  if (s !== src || nf !== f) out.set(nf, s);
}

for (const [a, b] of move) { fs.mkdirSync(path.dirname(path.join(ROOT, b)), { recursive: true }); git("mv", a, b); }
for (const [f, s] of out) fs.writeFileSync(path.join(ROOT, f), s);

const after = tracked(), movedNew = new Set(move.values());
for (const f of after) {
  if (!TEXT.test(f) || /(^|\/)node_modules\//.test(f) || HISTORY.some((h) => h.test(f))) continue;
  const s = fs.readFileSync(path.join(ROOT, f), "utf8"), lines = s.split("\n");
  lines.forEach((l, i) => {
    if (movedNew.has(f) && CODE.test(f) && /\bimport\s*\(\s*`|new\s+URL\s*\(\s*`|new\s+Worker\s*\(\s*['"`]/.test(l)) notes.push(`template/worker specifier  ${f}:${i + 1}: ${l.trim().slice(0, 140)}`);
    for (const [a, b] of move) {
      const url = servedAt(a);
      if (url && !(served(a) && served(b)) && new RegExp(`(?<![\\w.-])\\.?${esc(url)}(?![\\w-])`).test(l)) notes.push(`served URL ${url}  ${f}:${i + 1}: ${l.trim().slice(0, 140)}`);
    }
    if (!/^(test|tools|bench)\//.test(f) || f === "tools/mv-module.ts") return;
    for (const [a] of move) {
      const base = a.split("/").pop()!, inLib = a.replace(/^client\/lib\//, "");
      if (new RegExp(`['"\`]${esc(base)}['"\`]`).test(l)) notes.push(`bare basename ${base}  ${f}:${i + 1}: ${l.trim().slice(0, 140)}`);
      if (new RegExp(`(?<![\\w/-])lib/${esc(inLib)}`).test(l) && !l.includes("/lib/")) notes.push(`lib-relative ${base}  ${f}:${i + 1}: ${l.trim().slice(0, 140)}`);
      else if (a.startsWith("client/lib/") && inLib.includes("/") && new RegExp(`['"\`]${esc(inLib)}['"\`]`).test(l)) notes.push(`lib-relative ${base}  ${f}:${i + 1}: ${l.trim().slice(0, 140)}`);
    }
  });
}
console.log(`moved ${move.size} files; rewrote ${counts.spec} specifiers, ${counts.cite} citations, ${counts.url} served URLs in ${touched.size} files`);
for (const n of [...new Set(notes)]) console.log("READ  " + n);
process.exit(check() ? 0 : 1);

function check(): boolean {
  const known: Record<string, string> = JSON.parse(fs.readFileSync(path.join(ROOT, KNOWN), "utf8"));
  const bad: string[] = [], seen = new Set<string>();
  for (const f of tracked()) {
    if (!CODE.test(f) || /(^|\/)node_modules\//.test(f)) continue;
    let s: string; try { s = fs.readFileSync(path.join(ROOT, f), "utf8"); } catch { continue; }
    for (const m of s.matchAll(CHECK_SPEC)) {
      if (/^new/.test(m[1]) && !/^\s*,\s*import\.meta\.url/.test(s.slice(m.index! + m[0].length))) continue;
      const bare = m[3].replace(/[?#].*$/, "");
      if (/\$\{|\*|<|…/.test(bare) || base(f, bare)) continue;
      if (`${f} ${m[3]}` in known) { seen.add(`${f} ${m[3]}`); continue; }
      bad.push(`${f}:${s.slice(0, m.index).split("\n").length} ${m[3]}`);
    }
  }
  const stale = Object.keys(known).filter((k) => !seen.has(k));
  for (const b of bad) console.log("UNRESOLVED " + b);
  for (const k of stale) console.log(`STALE ${k}  (in ${KNOWN}, but it resolves now or is gone: take it off)`);
  console.log(bad.length || stale.length ? `${bad.length} relative specifiers resolve nothing, ${stale.length} stale ${KNOWN} rows` : `every relative specifier resolves (${seen.size} known in ${KNOWN})`);
  return !bad.length && !stale.length;
}
