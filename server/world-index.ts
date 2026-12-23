import fs from "node:fs";
import path from "node:path";
import { WORLDS_DIR, ROOT, OPT_DIR, BACKUPS_DIR } from "./config.ts";
import { isWorldDir, isSwapUnfinished, isWorldBearing } from "./live-host.ts";
import { oldWorldAt, type OldWorld } from "./old-worlds.ts";
import { modLogAt } from "./custody.ts";
import { readLogBytes } from "./durable.ts";
import { directoryFor } from "./directory.ts";
import { recogniseOwner, type OldOwner, type Recognised } from "./owner-recognise.ts";
import { opsOf, redactedOpsIn, REDACTED } from "../shared/protocol/fold.js";
import { canonRoles } from "../shared/protocol/old-roles.js";
import { WORLD_NAME_RE } from "./limits.ts";
import { foldWorldName, caseCollisionGroups } from "../shared/world-name.js";
import { runOneShot } from "./one-shot.ts";
import { roleConflictBy } from "./role-conflict.ts";

const TRACE = process.env.EIDO_TEST_ACCESS_TRACE ?? "";
export function accessTrace(ev: "lookup" | "read" | "refresh" | "owners" | "load", name: string) {
  if (TRACE) try { fs.appendFileSync(TRACE, JSON.stringify({ ev, name }) + "\n"); } catch { }
}

export type AccessRead = { worldComp: Record<string, any>; mod: any[] };
export type Owners = OldOwner[];
export type IndexEntry = { kind: "none" } | { kind: "interrupted" } | { kind: "saved"; access: AccessRead | null } | { kind: "role-conflict"; access: AccessRead | null; ids: string[] }
  | { kind: "case-conflict"; siblings: string[] }
  | { kind: "old"; old: OldWorld; owners: Owners | null; ready: Promise<void> | null };
const NONE: IndexEntry = { kind: "none" };
const PROBES = ["", "world.jsonl", "world.mod.jsonl", "log.jsonl", "translation.lock"];
const held = new Map<string, { key: string; e: IndexEntry }>();
let listing = new Set<string>(), caseConflicts = new Map<string, string[]>(), listKey = "", listedAt = 0;
const pending = new Set<Promise<unknown>>();

const statKey = (p: string): string => { try { const s = fs.lstatSync(p); return `${s.ino}:${s.size}:${s.mtimeMs}`; } catch { return "-"; } };
function relist(now: number) {
  const k = statKey(WORLDS_DIR);
  if (k === listKey && now - listedAt < 2000) return;
  try { listing = new Set(fs.readdirSync(WORLDS_DIR)); } catch { listing = new Set(); }
  const groups = new Map<string, string[]>();
  for (const [folded, names] of caseCollisionGroups([...listing].filter((n) => WORLD_NAME_RE.test(n)))) {
    const worlds = names.filter((n) => isWorldBearing(path.join(WORLDS_DIR, n)));
    if (worlds.length > 1) groups.set(folded, worlds);
  }
  caseConflicts = groups;
  listKey = k; listedAt = now;
}

/** What `name` is. `loaded`: the server holds it (its access state is its live fold's), so its entry isn't re-read as its log grows. */
export function lookup(name: string, { loaded = false } = {}): IndexEntry {
  accessTrace("lookup", name);
  return entry(name, loaded);
}
function entry(name: string, loaded: boolean, sweeping = false): IndexEntry {
  if (!WORLD_NAME_RE.test(name)) return NONE;
  relist(Date.now());
  const d = path.join(WORLDS_DIR, name), key = PROBES.map((p) => statKey(path.join(d, p))).join("|");
  if (!listing.has(name)) { if (!fs.existsSync(d)) return NONE; listKey = ""; relist(Date.now()); if (!listing.has(name)) return NONE; }   // a world copied in within relist's 2 s
  const siblings = caseConflicts.get(foldWorldName(name)) ?? null;
  if (siblings && siblings.includes(name)) {
    held.delete(name);   // never cache case-conflict in `held` so removing the conflicting sibling cleanly recovers even when `loaded` is true
    return { kind: "case-conflict", siblings };
  }
  const h = held.get(name);
  if (h && (h.key === key || loaded)) return h.e;
  if (loaded) return { kind: "saved", access: null };
  const e = read(name, sweeping); held.set(name, { key, e }); return e;
}

/** Is this proven asker the old world's owner? Read off the entry lookup() returned (null for any other kind, or owners not
 *  read): no log read, no CLI. */
export function ownerIn(e: IndexEntry, proven: { account: string; name: string } | null): Recognised | null {
  if (e.kind !== "old" || !e.owners || !proven) return null;
  return recogniseOwner(e.owners, proven.account, proven.name || null, (n) => directoryFor(WORLDS_DIR).accountsNamed(n));
}

/** Read every world in WORLDS_DIR into the index, owners included (the server awaits it before it listens); then, every
 *  2 s, re-read in the background whatever changed, so an asker rarely meets a change first (a lookup that does still reads
 *  it then: a world made a moment ago is joinable at once). */
export async function warmIndex(isLoaded: (name: string) => boolean = () => false) {
  const sweep = () => { relist(Date.now()); for (const name of listing) entry(name, isLoaded(name), true); };
  sweep(); await Promise.all([...pending]);
  setInterval(sweep, 2000).unref?.();
}

/** Every role-conflict world here (PROTOCOL §7), by name, read through the index: the boot notice's list. */
export function roleConflictWorlds(): { name: string; ids: string[] }[] {
  relist(Date.now());
  return [...listing].sort().flatMap((name) => { const e = entry(name, false); return e.kind === "role-conflict" ? [{ name, ids: e.ids }] : []; });
}
/** Every case-conflicting group of world-bearing directories in WORLDS_DIR, sorted: the boot notice's list. */
export function caseConflictWorlds(): string[][] {
  relist(Date.now());
  return [...caseConflicts.keys()].sort().map((k) => caseConflicts.get(k)!);
}

function read(name: string, sweeping: boolean): IndexEntry {
  accessTrace(sweeping ? "refresh" : "read", name);
  const d = path.join(WORLDS_DIR, name);
  if (isSwapUnfinished(d)) return { kind: "interrupted" };
  if (isWorldDir(d)) { const { access, conflicts } = readAccess(d); return conflicts.length ? { kind: "role-conflict", access, ids: conflicts } : { kind: "saved", access }; }   // §7: a role-conflict log isn't served
  const old = oldWorldAt(WORLDS_DIR, name);
  if (!old) return NONE;
  const e = { kind: "old" as const, old, owners: null as Owners | null, ready: null as Promise<void> | null };
  if (old.kind === "translatable") {
    const p: Promise<void> = ownersOf(name).then((o) => { e.owners = o; }).finally(() => { pending.delete(p); e.ready = null; });
    pending.add(p); e.ready = p;
  }
  return e;
}

const WORLD_ENTITY_LINE = /"id"\s*:\s*"@world"/, REDACTION_LINE = /"kind"\s*:\s*"redaction"/;
const isAccessComp = (k: unknown) => typeof k === "string" && (k === "access" || k === "default-role" || k === "role-defs" || k.startsWith("roles:"));
/** The access state (null when the log or moderator log can't be read) and the conflicting role ids, which survive an unreadable moderator log.
 *  It reads @world's access lines and every redaction, and a redacted access value reads as the fold reads it (§12). */
function readAccess(d: string): { access: AccessRead | null; conflicts: string[] } {
  const worldComp: Record<string, any> = {}, conflicts = new Set<string>(), held: any[] = [];   // held: the lines read, by seq (sparse)
  try {
    readLogBytes(path.join(d, "world.jsonl"), { cut: false }).toString("utf8").split("\n").forEach((line, seq) => {
      if (!line || !(WORLD_ENTITY_LINE.test(line) || REDACTION_LINE.test(line) || line.includes("\\u"))) return;   // a \u escape could spell @world or role-defs (PROTOCOL §7)
      try { held[seq] = JSON.parse(line); } catch { } });
    const redacted = redactedOpsIn(held);
    held.forEach((e, seq) => {
      if (e?.kind !== "change") return;
      let ops: any[] = []; try { ops = opsOf(e); } catch { return; }
      ops.forEach((o, i) => {
        if (o?.id !== "@world" || !isAccessComp(o.comp)) return;
        const red = o.op === "set" && redacted(seq, e, i, o);
        for (const id of roleConflictBy(o, red)) conflicts.add(id);
        if (o.op === "set" && red) worldComp[o.comp] = REDACTED;
        else if (o.op === "set" && o.value && typeof o.value === "object") worldComp[o.comp] = canonRoles("@world", o.comp, o.value);   // as the fold reads it (an old member is basic)
        else if (o.op === "delete") delete worldComp[o.comp];
      });
    });
  } catch { return { access: null, conflicts: [] }; }
  let mod: any[] | null = null; try { mod = modLogAt(path.join(d, "world.mod.jsonl")).mod; } catch { }
  return { access: mod ? { worldComp, mod } : null, conflicts: [...conflicts].sort() };
}

async function ownersOf(name: string): Promise<Owners | null> {
  accessTrace("owners", name);
  try {
    const r = await runOneShot([process.execPath, path.join(ROOT, "tools", "world.ts"), "owners-of", "--", name],
      { cwd: ROOT, env: { ...process.env, WORLDS_DIR, BACKUPS_DIR, OPT_DIR }, guardMs: 120_000, label: `owners-of ${name}` });
    if (!r.accepted || r.code !== 0) return null;
    const l = r.out.split("\n").find((x) => x.startsWith("owners-json "));
    const o = l ? JSON.parse(l.slice("owners-json ".length)) : null;
    return Array.isArray(o) ? o.map((x: any) => ({ name: String(x?.name ?? ""), account: typeof x?.account === "string" ? x.account : null, unbound: String(x?.unbound ?? ""),
      mainSubs: Array.isArray(x?.mainSubs) ? x.mainSubs.map(String) : [] })) : null;
  } catch { return null; }
}
