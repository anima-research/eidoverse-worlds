import fs from "node:fs";
import path from "node:path";

type Any = any;
const ACCOUNTISH = /^(human|agent|aid1|local|service):/;
export type Known = { subs: string[]; from: string[] };

/** name (any case) → what main recorded for it. `self`: the world being translated (its own log is read by the mapper). */
export function oldAccountsByName(worldsDir: string, { self }: { self?: string } = {}) {
  const by = new Map<string, Map<string, Set<string>>>();
  const note = (name: unknown, sub: unknown, from: string) => {
    if (typeof name !== "string" || !name || typeof sub !== "string" || !ACCOUNTISH.test(sub) || ACCOUNTISH.test(name)) return;
    const k = name.toLowerCase(); let m = by.get(k); if (!m) by.set(k, (m = new Map()));
    let s = m.get(sub); if (!s) m.set(sub, (s = new Set())); s.add(from); };
  const pf = path.join(worldsDir, ".principals.json");
  try { if (fs.existsSync(pf)) for (const [sub, p] of Object.entries<Any>(JSON.parse(fs.readFileSync(pf, "utf8")) ?? {}))
    if (p && typeof p.name === "string" && (p.kind === "human" || p.kind === "agent")) note(p.name, sub, ".principals.json"); }
  catch { }
  for (const w of fs.existsSync(worldsDir) ? fs.readdirSync(worldsDir).sort() : []) {
    if (w.startsWith(".") || w === self) continue;
    const d = path.join(worldsDir, w); let f = path.join(d, "log.jsonl");
    try { if (fs.lstatSync(d).isSymbolicLink() || !fs.statSync(d).isDirectory()) continue; } catch { continue; }
    if (fs.existsSync(path.join(d, "world.jsonl")) || !fs.existsSync(f)) f = path.join(d, "log.original.jsonl");
    if (!fs.existsSync(f)) continue;
    const from = `${w}'s log`;
    for (const l of fs.readFileSync(f, "utf8").split("\n")) { if (!/"sub"|Sub"/.test(l)) continue;
      let e: Any; try { e = JSON.parse(l); } catch { continue; } const a = e?.args ?? {};
      if ((e?.verb === "grant" || e?.verb === "ban") && typeof a.id === "string") note(a.id, a.sub, from);
      if (e?.verb === "genesis") for (const [k, v] of Object.entries<Any>(a.roles ?? {})) if (k !== "*") note(k, v?.sub, from);
      if (e?.verb === "spawn" || e?.verb === "light") note(a.placer?.id, a.placer?.sub, from);
      if (e?.verb === "behavior" && !["door", "world", "sim"].includes(e.actor) && !/^bhv:/i.test(String(e.actor))) note(e.actor, a.bySub, from); }
  }
  return (name: string): Known | null => { const m = by.get(String(name).toLowerCase()); if (!m) return null;
    return { subs: [...m.keys()].sort(), from: [...new Set([...m.values()].flatMap((s) => [...s]))].sort() }; };
}
