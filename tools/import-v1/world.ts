import { warmLamps, lampsOf } from "./lamps.ts";
import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { TRUST_NAMES } from "../../server/config.ts";
import { OPERATOR_BIND } from "../../server/oldworlds.ts";
import { directoryFor, foldName, idOfBytes, ACCOUNT_SHAPE, type Entry } from "../../server/directory.ts";
import { mainKnowledge, type Known } from "../../server/mainknew.ts";
import { recogniseOwner } from "../../server/ownerrecognise.ts";
import { agentTokens, HN_ISS } from "../../server/auth.ts";
import { custodyAt, modLogAt } from "../../server/custody.ts";
import { custodyFileIn } from "../../server/keyfiles.ts";
import { seal, operatorRepair } from "../../shared/protocol/authority.js";
import { emptyState as v1Empty, foldEntry } from "./fold.js";
import { openLive } from "../../server/livehost.ts";
import { ENGINE_CATALOGUE, warm } from "../../server/modelcatalogue.ts";
import { readLog, fold, digest, keyOk } from "../../shared/protocol/fold.js";
import { simFold } from "../../shared/protocol/simlayer.js";
import { translate, TRANSLATOR, translatorVersion, DROPPED, deferredFeatures, deferredRefusal, watchGrants, watchRefusal, accountIn, isAccount, isAccountName } from "./translate-v1.js";
import { sha256 } from "../../shared/protocol/hash.js";
import { jcs } from "../../shared/protocol/fold.js";
import { idWithName } from "../../shared/protocol/names.js";
import { putBlobFile } from "../../server/durable.ts";
import { v1FoldBuild } from "./build.ts";
import { provenanceAt } from "../../server/provenance.ts";
import { contentAddressOf, recordEido, storeNameMatches } from "../../server/eidoindex.ts";

type Any = any;

/** The approval of a translation, bound to the dry-run report's hash (review of PR #260, Mica, item 6: "owner/operator
 *  countersign"; rereview blocker 1). A translation names NO founder and carries NO owner's signature: v1 logs record accounts,
 *  never keys, so nothing can yet bind a key to the old world's owner, and a key the CLI was handed would be the operator's
 *  choice recorded as "the owner approved" (and installed as tier 0). Until something can attest that a key is the v1 owner's
 *  (a home-node attestation, later), the approval is the OPERATOR's countersignature alone (the host's custody operator key,
 *  server/custody.ts signOperator) over approvalText(world, report), with `owner: null` and NO_OWNER recorded verbatim (the
 *  CLI's --operator-only-no-owner). Checked by world.ts before anything is written and AGAIN here, before the log is written
 *  (approvalProblem): an approval carrying an owner's signature, or with the countersignature missing, not verifying, or over
 *  another hash, is refused; translateV1World then also refuses a countersignature by any key but this host's operator key. */
export type Sig = { key: string; sig: string };
export type Approval = { report: string; owner: null; operator: Sig; noOwner: string };
export const approvalText = (world: string, report: string) => `eidoverse-approve-translation:${world}:${report}`;
export const NO_FOUNDER = "nothing can yet bind a key to the old world's owner (v1 logs record accounts, not keys), so a translation can't name a founder or carry an owner's signature";
export const NO_OWNER = "no owner approved this translation: nothing can yet bind a key to the old world's owner (v1 logs record accounts, not keys), so no owner was attested and the world's tier 0 is empty; the operator ran it with --operator-only-no-owner, and the operator's countersignature is the only signature";
const ed25519Pub = (key: string) => crypto.createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(key.slice(8), "base64url")]), format: "der", type: "spki" });
/** Does `sig` (base64 or base64url) verify over `msg` for the governance key `key`? */
export const verifySig = (key: string, msg: string, sig: string) => { try { return !!key && !!sig && crypto.verify(null, Buffer.from(msg), ed25519Pub(key), Buffer.from(String(sig).replace(/-/g, "+").replace(/_/g, "/"), "base64")); } catch { return false; } };
/** Why this approval can't stand for world `world`, or null when the operator's countersignature verifies over
 *  approvalText(world, report), the owner is null and NO_OWNER is recorded. The one rule for the CLI and the writer. */
export function approvalProblem(world: string, a: Approval | null | undefined): string | null {
  if (!a || typeof a !== "object" || !/^[0-9a-f]{64}$/.test(String(a.report ?? ""))) return "the approval names no report hash (64 hex, as --dry-run prints it)";
  if ((a as any).owner !== null) return `it carries an owner's signature (owner must be null): ${NO_FOUNDER}; translate on the operator's countersignature alone with --no-founder-key --operator-only-no-owner`;
  const text = approvalText(world, a.report);
  if (!a.operator?.key || !a.operator?.sig) return `no operator countersignature: the host's custody operator key must sign "${text}" (world.ts signs it from .custody.json)`;
  if (!keyOk(a.operator.key)) return `the operator's key ${a.operator.key} is not a governance key (ed25519:<base64url of 32 bytes>)`;
  if (!verifySig(a.operator.key, text, a.operator.sig)) return `the operator's countersignature doesn't verify for ${a.operator.key} over "${text}": not this host's countersignature of this report`;
  if (a.noOwner !== NO_OWNER) return `no owner's signature can exist (${NO_FOUNDER}), so a translation runs on the operator's countersignature alone, and only with --operator-only-no-owner, which records that no owner was attested`;
  return null;
}
/** The approval as the CLI builds it: the operator's countersignature (made here, from the host's custody), owner null, NO_OWNER. */
export function makeApproval(world: string, report: string, { operator }: { operator: { key: string; sign: (msg: string) => string } }): Approval {
  return { report, owner: null, operator: { key: operator.key, sig: operator.sign(approvalText(world, report)) }, noOwner: NO_OWNER };
}

function readOld(srcBytes: Buffer) {
  let unparsed = 0;
  const old = srcBytes.toString("utf8").split("\n").filter((l) => l.trim()).flatMap((l) => { try { return [JSON.parse(l)]; } catch { unparsed++; return []; } });
  return { old, unparsed };
}

/** Map v1 account subjects and bare names to this host's live account identifiers. Shared by identityMapper and snapshot-oracle's whoFrom so both bind names identically. */
export function accountResolver({ known = null }: { known?: ((name: string) => Known | null) | null } = {}) {
  const agents = agentTokens();
  const liveAccount = (sub: string) => (/^agent:/.test(sub) && !/^agent:token:/.test(sub) ? (agents.bySub.has(sub) ? `agent:token:${agents.bySub.get(sub)!.toLowerCase()}` : `aid1:${HN_ISS}:${sub}`) : sub);
  const accountForName = (name: string): string | undefined => {
    if (agents.names.has(name.toLowerCase())) return `agent:token:${name.toLowerCase()}`;
    if (TRUST_NAMES) return `local:${name.toLowerCase()}`;
    if (!known || isAccount(name) || ["door", "world", "sim", "*"].includes(name) || /^bhv:/i.test(name)) return undefined;
    const k = known(name);
    if (!k) return undefined;
    const accts = [...new Set(k.subs.map(liveAccount))];
    return accts.length === 1 && ACCOUNT_SHAPE.test(accts[0]) ? accts[0] : undefined;
  };
  return { agents, liveAccount, accountForName };
}
/** Explicit (name, sub) pairs stamped in a v1 log, in log order. Shared by identityMapper and snapshot-oracle. */
export function logBindingsOf(old: Any[]): [string, string][] {
  const out: [string, string][] = [];
  for (const e of old) { const a = e?.args ?? {};
    if ((e?.verb === "grant" || e?.verb === "ban") && typeof a.id === "string" && typeof a.sub === "string") out.push([a.id, a.sub]);
    if (e?.verb === "genesis") for (const [k, v] of Object.entries<Any>(a.roles ?? {})) if (k !== "*" && typeof v?.sub === "string") out.push([k, v.sub]);
    if ((e?.verb === "spawn" || e?.verb === "light") && typeof a.placer?.id === "string" && isAccount(a.placer.sub)) out.push([a.placer.id, a.placer.sub]);
    if (e?.verb === "behavior" && typeof e.actor === "string" && !["door", "world", "sim"].includes(e.actor) && !/^bhv:/i.test(e.actor) && isAccount(a.bySub)) out.push([e.actor, a.bySub]); }
  return out;
}

function identityMapper(old: Any[], dir: ReturnType<typeof directoryFor> | null, { salt, accountSalt, known = null, owner = null }: { salt: Buffer; accountSalt: Buffer; known?: ((name: string) => Known | null) | null; owner?: OwnerClaim | null }) {
  const planned: Record<string, Entry> = {}; const memo = new Map<string, string>();
  const fromOf = new Map<string, string>();
  const unbound = new Map<string, string>();
  const unboundCode = new Map<string, "none" | "several" | "foreign">();
  const { agents, liveAccount } = accountResolver({ known });
  const nameKey = (n: string) => `name:${n}`;
  const names = new Set<string>(), banned = new Set<string>();
  for (const e of old) { const a = e?.args ?? {};
    if (typeof e?.actor === "string") names.add(e.actor);
    if (e?.verb === "grant" && typeof a.id === "string") names.add(a.id);
    if ((e?.verb === "ban" || e?.verb === "unban") && typeof a.id === "string") banned.add(a.id);
    if (e?.verb === "say" && typeof a.to === "string") names.add(a.to);
    for (const s of [a.sub, a.placer?.sub, a.bySub]) if (isAccount(s)) names.add(s);
    if (e?.verb === "genesis") for (const [k, v] of Object.entries<Any>(a.roles ?? {})) if (k !== "*") { names.add(k); if (isAccount(v?.sub)) names.add(v.sub); } }
  const unlowered = (k: string) => {
    const among = (set: Set<string>) => [...set].filter((n) => n.toLowerCase() === k);
    const c = among(names); if (c.length) return c.length === 1 ? c[0] : k;
    const b = new Set(among(banned)); return b.size === 1 ? [...b][0] : k; };
  const stable = (key: string) => idOfBytes(crypto.createHmac("sha256", key.startsWith("name:") ? salt : accountSalt).update(key).digest());
  const who = (name0: string, { sub, lowered = false, from = "this world's log" }: { sub?: string; lowered?: boolean; from?: string } = {}) => {
    const name = lowered && sub === undefined ? unlowered(name0) : name0;
    const acct = sub !== undefined ? liveAccount(sub) : (isAccountName(name) ? liveAccount(name) : agents.names.has(name.toLowerCase()) ? `agent:token:${name.toLowerCase()}` : TRUST_NAMES ? `local:${name.toLowerCase()}` : undefined);
    const display = isAccountName(name) || name === sub ? null : name;
    const key = acct ?? nameKey(name);
    if (acct && !fromOf.has(acct)) fromOf.set(acct, sub !== undefined || isAccountName(name) ? from : agents.names.has(name.toLowerCase()) ? "tokens.json (an enrolled agent's name)" : "TRUST_NAMES (a private server: a name is its local account)");
    let id = (sub === undefined && display !== null ? memo.get(nameKey(display)) : undefined) ?? memo.get(key) ?? (acct && dir ? dir.idOfSub(acct) : null) ?? null;
    if (!id) { id = stable(key); if (!dir?.entry(id)) planned[id] = { name: display || "someone", subs: acct ? [acct] : [], kind: acct ? "account" : "imported", since: Date.now() }; }
    if (display && planned[id]?.name === "someone") planned[id].name = display;
    memo.set(key, id); if (display !== null) memo.set(nameKey(display), id); return id; };
  for (const [n, s] of logBindingsOf(old)) who(n, { sub: s });
  if (owner?.how === "name") who(owner.by, { sub: owner.account, from: "bound by name (provisional): they upgraded it as its owner" });
  const banOnly = [...banned].filter((b) => ![...names].some((n) => n.toLowerCase() === b.toLowerCase()));
  if (known && !TRUST_NAMES) for (const n of [...names, ...banOnly].sort()) {
    if (isAccount(n) || ["door", "world", "sim", "*"].includes(n) || /^bhv:/i.test(n) || memo.has(nameKey(n)) || agents.names.has(n.toLowerCase())) continue;
    const k = known(n); if (!k) { unbound.set(n, "main recorded no account for this name"); unboundCode.set(n, "none"); continue; }
    const accts = [...new Set(k.subs.map(liveAccount))];
    if (accts.length === 1 && ACCOUNT_SHAPE.test(accts[0])) who(n, { sub: k.subs[0], from: `main's ${k.from.join(" and ")}` });
    else unboundCode.set(n, accts.length > 1 ? "several" : "foreign"), unbound.set(n, accts.length > 1 ? `main recorded ${accts.length} accounts under this name (${k.from.join(", ")}): which one is theirs isn't guessed` : `main recorded an account that isn't one here (${accts[0].split(":")[0]}:…)`); }
  const describe = (id: string) => { const e = planned[id] ?? dir?.entry(id) ?? null; if (!e) return null;
    const acct = e.subs[0]; return { name: e.name, account: acct ? acct.split(":").slice(0, 2).join(":") : null, from: acct ? (fromOf.get(acct) ?? "this server's directory") : null, why: acct ? null : (unbound.get(e.name) ?? "main recorded no account for this name") }; };
  const accountOf = (id: string) => { const e = planned[id] ?? dir?.entry(id) ?? null; const acct = e?.subs[0] ?? null;
    return { name: e?.name ?? id, account: acct, from: acct ? (fromOf.get(acct) ?? "this server's directory") : null, unbound: acct ? null : (unboundCode.get(e?.name ?? "") ?? "none") }; };
  return { who, planned, stable, idOfName: (n: string) => memo.get(nameKey(n)), describe, accountOf };
}
function identitySalt(worldsDir: string, sourceSha256: string): { salt: Buffer; accountSalt: Buffer } {
  const c = custodyAt(custodyFileIn(worldsDir));
  return { salt: crypto.createHmac("sha256", c.secret("import-v1 identity")).update(sourceSha256).digest(), accountSalt: c.secret("import-v1 account identity") };
}
const sha256Hex = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");

/** The old world's owners as an upgrade checks them (server/ownerrecognise.ts; the server holds them in its access index, world.ts owners-of): the v1 fold's final owner
 *  roles, each through the translation's own identity mapper (mints no identity, writes none; the host's custody key, if none yet, is minted). Accounts stay in this process. */
export function oldOwners(srcDir: string) {
  const srcBytes = fs.readFileSync(path.join(srcDir, "log.jsonl")), { old } = readOld(srcBytes);
  const st: Any = v1Empty(); for (const e of old) if (e?.verb !== "genesis") foldEntry(st, e);
  const worlds = path.dirname(path.resolve(srcDir)), self = path.basename(path.resolve(srcDir));
  const known = mainKnowledge(worlds, { self });
  const m = identityMapper(old, directoryFor(worlds), { ...identitySalt(worlds, sha256Hex(srcBytes)), known });
  return Object.entries<Any>(st.roles ?? {}).filter(([k, v]) => k !== "*" && v?.role === "owner").sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => {
    const a = m.accountOf(m.who(k, { sub: (v && typeof v.sub === "string" ? v.sub : undefined) ?? (isAccountName(k) ? k : undefined) }));
    const byName = !!a.from?.startsWith("TRUST_NAMES");
    const name = byName ? k : a.name;
    return { name, account: byName ? null : a.account, unbound: byName ? "none" as const : a.unbound, mainSubs: known(name)?.subs ?? [] }; });
}
const recognisedSeen = new Map<string, ReturnType<typeof recognise>>();
export function ownerRecognised(srcDir: string, account: string | null, name: string | null) {
  let head = ""; try { const st = fs.statSync(path.join(srcDir, "log.jsonl")); head = `${st.size}:${st.mtimeMs}`; } catch { }
  const key = JSON.stringify([path.resolve(srcDir), head, account, name]);
  if (!recognisedSeen.has(key)) recognisedSeen.set(key, recognise(srcDir, account, name));
  return recognisedSeen.get(key)!;
}
function recognise(srcDir: string, account: string | null, name: string | null) {
  return recogniseOwner(oldOwners(srcDir), account, name, (n) => directoryFor(path.dirname(path.resolve(srcDir))).accountsNamed(n));
}
type OwnerClaim = { by: string; how: "bound" | "name"; account: string };
function ownerClaimOf(srcDir: string, claim?: { account: string; name: string } | null): OwnerClaim | null {
  if (!claim?.account) return null;
  const o = ownerRecognised(srcDir, claim.account, claim.name || null);
  return o.recognised ? { by: o.owner!, how: o.recognised, account: claim.account } : null;
}
export const CLAIM = "this world has no owner: whoever performs this upgrade becomes its owner (an operator-repair set by them, recorded); everyone else keeps main's rights here, builder's permissions and generate";

const watchOf = (old: Any[]) => { const st: Any = v1Empty(); for (const e of old) if (e?.verb !== "genesis") foldEntry(st, e); return watchGrants(st, Date.now()); };
const hostContent = (p: string) => { const h = contentAddressOf(p); return h ? `sha256:${h}` : null; };
const bindAdvice = (world: string, id: string) => `${OPERATOR_BIND}${world} ${id} <their account>`;
export function peopleOf(world: string, r: Any, describe: (id: string) => Any) {
  const rank = (x: string) => ["owner", "moderator", "builder", "basic"].indexOf(x) >>> 0;
  const out = Object.entries<Any>(r.final?.translated?.["@world"] ?? {}).filter(([k]) => k.startsWith("roles:")).map(([k, v]) => {
    const id = k.slice(6), d = describe(id); const name = d?.name ?? id, role = String(v?.role ?? "?");
    return d?.account ? { name, role, id, account: d.account, from: d.from }
      : { name, role, id, account: null, why: d?.why ?? "not in the directory", bind: bindAdvice(world, id) }; });
  return out.sort((a, b) => rank(a.role) - rank(b.role) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
/** Who the translated world bans (its imported-bans, filed in world.mod.jsonl), as peopleOf says who holds a role: bound
 *  {name, account, from, check?} or {name, account: null, why, bind}. `check`: bound by name alone, so a guest namesake isn't them. */
export function bansOf(world: string, r: Any, describe: (id: string) => Any) {
  return Object.keys(r.final?.translated?.["@world"] ?? {}).filter((k) => k.startsWith("imported-bans:")).map((k) => {
    const id = k.slice("imported-bans:".length), d = describe(id); const name = d?.name ?? id;
    return d?.account ? { name, id, account: d.account, from: d.from, ...(/^main's /.test(d.from ?? "") ? { check: `bound by name through ${d.from}: if the one banned was a guest wearing the name, this is someone else (lift it: operator-repair unban)` } : {}) }
      : { name, id, account: null, why: d?.why ?? "not in the directory", bind: bindAdvice(world, id) }; })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
/** The upgrade's safety net (R 10-27 "don't lock anyone out of their worlds"): words when the translated world has owners
 *  and none is bound to an account, naming them, else null. A warning, never a refusal: an old-format world admits nobody until
 *  it is upgraded, and after it a server operator enters every world and can bind its owner (operator-repair bind) or set one. */
export function ownerWarning(world: string, people: Any[] = []): string | null {
  const owners = people.filter((p) => p.role === "owner");
  if (!owners.length || owners.some((p) => p.account)) return null;
  return `no owner of "${world}" is bound to an account: ${owners.map((p) => p.name).join(", ")}. Until one is, nobody who signs in is its owner; `
    + `a server operator still enters it and can bind them (${owners.map((p) => bindAdvice(world, p.id)).join("; ")}) or give it to someone with operator-repair set (docs/operator/TRANSLATING-OLD-WORLDS.md)`;
}
/** The owners' note names the things still guarded at the end (translate-v1 guardIds), an escaped id with its old name beside
 *  it: all of five or fewer, else five, how many more, and where the rest are (#394 bot 5). "" for none. */
export const guardsNamed = (ids: string[], rest: string) => (ids.length ? `: ${ids.slice(0, 5).map(idWithName).join(", ")}${ids.length > 5 ? ` and ${ids.length - 5} more (${rest})` : ""}` : "");
const claims = (claim: unknown, people: Any[]) => !!claim && !people.some((p) => p.role === "owner");
/** Every translation ends with an owner: world.ts translate refuses a world with none and no claim, naming the fix; else null. */
export function ownerlessRefusal(world: string, people: Any[], claim: unknown): string | null {
  if (claim || people.some((p) => p.role === "owner")) return null;
  return `"${world}" has no owner, and every translation ends with one: translate it with --claim and EIDO_UPGRADER_ACCOUNT=<the account that will own it> (yours, as SERVER_OPERATORS lists it), as the browser's upgrade does; everyone else keeps what main gave them (build and generate). Nothing was changed.`;
}
const outputOf = (r: Any) => `sha256:${sha256(jcs(r.final.translated))}`;
const posesPin = (srcDir: string) => { const f = path.join(srcDir, "poses.json"); if (!fs.existsSync(f)) return null; const b = fs.readFileSync(f); return { size: b.length, sha256: sha256Hex(b) }; };
function reportOf(srcBytes: Buffer, world: string, unparsed: number, deferred: Any[], r: Any, outLength = r.out.length, people: Any[] = [], claim = false, owner: OwnerClaim | null = null, bans: Any[] = [], output = outputOf(r), watch: string[] = [], poses: Any = null) {
  const report = {
    v: 1, world,
    trial: "This protocol is in a trial period (about a year): later versions may translate this world again, and stored data may change shape between them (PROTOCOL.md, start). Approving this report accepts that.",
    source: { file: "log.jsonl", size: srcBytes.length, sha256: sha256Hex(srcBytes), unparsedLines: unparsed, poses },
    translator: TRANSLATOR, fold: v1FoldBuild(), founderKey: null,
    entries: { old: r.stats.in, new: outLength, change: r.stats.change, divergences: r.stats.divergences },
    output,
    actorsRenamed: r.stats.renamed, tsClamped: r.stats.tsClamped ?? 0,
    guards: { becameLocks: r.stats.guards, stillGuardedAtEnd: r.stats.guardsLive, ...(r.stats.guardIds.length ? { ids: r.stats.guardIds } : {}) },
    ...(r.stats.launches !== undefined ? { physics: { launches: r.stats.launches, rests: r.stats.rests } } : {}),
    ...(r.stats.modelsHashed !== undefined ? { models: { hashed: r.stats.modelsHashed, unhashed: r.stats.modelsUnhashed } } : {}),
    dropped: DROPPED,
    deferred,
    ...(r.stats.mapped ? { mapped: r.stats.mapped } : {}),
    ...(r.stats.unmapped ? { unmapped: r.stats.unmapped } : {}),
    ...(r.stats.rights ? { rights: r.stats.rights } : {}),
    ...(r.stats.effects ? { effects: r.stats.effects } : {}),
    ...(r.stats.adjusted ? { adjusted: r.stats.adjusted } : {}),
    people,
    bans,
    ownerWarning: claim ? null : ownerWarning(world, people),
    ...(claim ? { claim: CLAIM } : owner ? { claim: { by: owner.by, how: owner.how } } : {}),
    ...(watch.length ? { watching: watch } : {}),
    refused: deferred.length ? deferredRefusal(deferred, `"${world}"`) : watchRefusal(watch, `"${world}"`),
  };
  return { report, hash: sha256(JSON.stringify(report)) };
}
/** A vehicle hull's measured box (model frame) from this host's catalogue, or null: the translator sets main's minY/maxY walls off by it. */
export const hullBox = (lib: unknown) => (typeof lib === "string" ? ENGINE_CATALOGUE.get(lib)?.box ?? null : null);
/** Measure the models of every thing a v1 world gives a vehicle, so the report and the translation read the same boxes (warm before either). */
export async function warmHulls(srcDir: string) {
  const { old } = readOld(fs.readFileSync(path.join(srcDir, "log.jsonl")));
  const veh = new Set(old.filter((e: Any) => e?.verb === "comp" && e.args?.type === "vehicle").map((e: Any) => String(e.args.id)));
  await warm(old.filter((e: Any) => e?.verb === "spawn" && veh.has(String(e.args?.id))).map((e: Any) => e.args.lib));
  await warmLamps(old.filter((e: Any) => e?.verb === "spawn").map((e: Any) => e.args?.lib));
}
function dryTranslation(old: Any[], srcDir: string, world: string, owner: OwnerClaim | null, sourceSha256: string, content: (p: string) => string | null = hostContent) {
  const worlds = path.dirname(path.resolve(srcDir));
  const m = identityMapper(old, directoryFor(worlds), { ...identitySalt(worlds, sourceSha256), known: mainKnowledge(worlds, { self: path.basename(path.resolve(srcDir)) }), owner });
  return { m, r: translateOld(old, world, { who: m.who, content }) };
}
let PROVENANCE: Any;
export function presetTranslatorProvenance(p: Any) { PROVENANCE = p; }
export function translatorProvenance() {
  if (PROVENANCE === undefined) try { PROVENANCE = provenanceAt(path.resolve(import.meta.dir, "../.."), "eidoverse-translate-v1", `${translatorVersion(TRANSLATOR)}.0.0`); }
  catch (e) { PROVENANCE = null; console.warn(`[provenance] ${(e as Error)?.message ?? e}: worlds translated by this process carry no genesis provenance`); }
  return PROVENANCE;
}
const translateOld = (old: Any[], world: string, opts: Any) => { const provenance = translatorProvenance();
  return translate(old, { foldBuild: v1FoldBuild(), namespace: world, boxOf: hullBox, lampsOf, ...(provenance ? { provenance } : {}), ...opts }); };
export function reportV1World(srcDir: string, { name, content, claim }: { name?: string; content?: (p: string) => string | null; claim?: boolean | { account: string; name: string } } = {}) {
  const src = path.join(srcDir, "log.jsonl");
  if (!fs.existsSync(src)) throw new Error(`${src}: no v1 log`);
  const srcBytes = fs.readFileSync(src);
  const { old, unparsed } = readOld(srcBytes);
  const world = name ?? path.basename(srcDir);
  const owner = typeof claim === "object" ? ownerClaimOf(srcDir, claim) : null;
  const { m, r } = dryTranslation(old, srcDir, world, owner, sha256Hex(srcBytes), content);
  const people = peopleOf(world, r, m.describe);
  return reportOf(srcBytes, world, unparsed, deferredFeatures(old), r, r.out.length, people, claims(claim, people), owner, bansOf(world, r, m.describe), outputOf(r), watchOf(old), posesPin(srcDir));
}

/** Translate a v1 world's log (srcDir/log.jsonl, never written: R9) into a NEW v4 world in destDir, with tier 0 of its
 *  genesis EMPTY: a translation names no founder (NO_FOUNDER), and a `founderKey` handed here is refused. `name`: the world's name, when destDir's own name isn't it (an in-place translation writes into a temporary sibling
 *  first: world.ts translate <world>); the world's own inventions are namespaced by it. `deferIdentities`: don't write the
 *  planned identities to the shared directory; return them (`planned`) for the caller to write once the world is really
 *  in place (an in-place translation writes into a temporary sibling that may still be thrown away: review of PR #260,
 *  import-v1/world.ts:86 — a failed attempt left its minted identities behind, and every retry minted more). */
export function translateV1World(srcDir: string, destDir: string, { founderKey, name, deferIdentities = false, approval, claim }: { founderKey?: unknown; name?: string; deferIdentities?: boolean; approval?: Approval; claim?: { account: string; name: string } } = {}) {
  if (founderKey !== undefined) throw new Error(`a translation takes no founder key: ${NO_FOUNDER}. Nothing written`);
  const src = path.join(srcDir, "log.jsonl");
  if (!fs.existsSync(src)) throw new Error(`${src}: no v1 log`);
  if (fs.existsSync(path.join(destDir, "world.jsonl")) || fs.existsSync(path.join(destDir, "log.jsonl"))) throw new Error(`${destDir} already holds a world`);
  const srcBytes = fs.readFileSync(src);
  const world = name ?? path.basename(destDir);
  const { old, unparsed } = readOld(srcBytes);
  const deferred = deferredFeatures(old);
  if (deferred.length) throw new Error(deferredRefusal(deferred, `"${world}"`)!);
  const watch = watchOf(old); if (watch.length) throw new Error(watchRefusal(watch, `"${world}"`)!);
  if (approval) { const bad = approvalProblem(world, approval);
    if (bad) throw new Error(`the approval is refused: ${bad}. Nothing written`); }
  const source = { size: srcBytes.length, sha256: sha256Hex(srcBytes), unparsedLines: unparsed };
  const dir = directoryFor(path.dirname(destDir));
  const srcWorlds = path.dirname(path.resolve(srcDir));
  const owner = ownerClaimOf(srcDir, claim);
  const cust = custodyAt(custodyFileIn(path.dirname(destDir)));
  if (approval && path.resolve(path.dirname(destDir)) !== path.resolve(srcWorlds)) throw new Error(`the approval is refused: "${destDir}" is not under the old world's worlds dir ${srcWorlds}, whose custody the dry run derived its identities from. Nothing written`);
  const { who, planned, stable, idOfName, describe } = identityMapper(old, dir, { ...identitySalt(path.dirname(destDir), source.sha256), known: mainKnowledge(srcWorlds, { self: path.basename(path.resolve(srcDir)) }), owner });
  if (approval && approval.operator.key !== cust.operator()) throw new Error(`the approval is refused: countersigned by ${approval.operator.key}, not this host's operator key ${cust.operator()}. Nothing written`);
  const addressed = new Map<string, string>();
  const content = (p: string) => { const h = contentAddressOf(p); if (!h) return null; addressed.set(h, p); if (!storeNameMatches(p)) renamedBlobs.push(p); return `sha256:${h}`; };
  const renamedBlobs: string[] = [];
  const approved = approval ? { report: approval.report, approval: { over: approvalText(world, approval.report), owner: null, operator: { key: approval.operator.key, sig: approval.operator.sig }, noOwner: NO_OWNER } } : undefined;
  const r = translateOld(old, world, { key: cust.sequencer(), operator: cust.operator(), nonce: crypto.randomBytes(16).toString("base64url"), who, content, ...(approved ? { approved } : {}) });
  if (r.stats.divergences) throw new Error(`translation diverged ${r.stats.divergences}× (first ${JSON.stringify(r.stats.firstDivergence)}): nothing written`);
  const people = peopleOf(world, r, describe), claiming = claims(claim, people);
  if (claim && !ACCOUNT_SHAPE.test(claim.account)) throw new Error(`the claim's account "${String(claim.account).slice(0, 40)}" isn't an account here. Nothing written`);
  if (approval) { const output = outputOf(dryTranslation(old, srcDir, world, owner, source.sha256).r);
    const now = reportOf(srcBytes, world, unparsed, deferred, r, r.out.length - 1, people, claiming, owner, bansOf(world, r, describe), output, [], posesPin(srcDir)).hash;
    if (now !== approval.report) throw new Error(`the approval is refused: it approves report ${approval.report}, but the report of the log being translated hashes to ${now}: the old log, the tool or the model bytes changed since the dry run, so what would be written isn't what was approved. Run the dry run again, read it, and approve its new hash. Nothing written`); }
  const text = seal(r.out, { sign: (m: string) => cust.sign(m) }).map((e: Any) => JSON.stringify(e)).join("\n") + "\n";
  const back = fold(readLog(text));
  const malformed = back.diagnostics.filter(([, c]: Any) => String(c).startsWith("malformed"));
  if (back.status !== "ok" || malformed.length) throw new Error(`the translated log doesn't read back clean (${back.status}, ${malformed.length} malformed: ${JSON.stringify(malformed.slice(0, 3))}): nothing written`);
  // and it carries no account subject anywhere (PROTOCOL §9.2; translate-v1 @16): the translator drops or maps every one whose
  // shape it knows, and a log that still holds one, from a shape it missed, is refused here rather than written for good
  { const acct = accountIn(readLog(text)); if (acct) throw new Error(`the translated log would carry an account subject at seq ${acct.seq}: ${acct.path} (PROTOCOL §9.2: no account subjects in values): nothing written`); }
  let sim: Any = null;
  if (r.stats.launches !== undefined) {
    const lines = readLog(text); const end = lines.reduce((m: number, e: Any) => (Number.isFinite(e?.ts) && e.ts > m ? e.ts : m), 0);
    const sf = simFold(lines, end, { models: {} });
    const flown = lines.filter((e: Any) => e?.kind === "physics").length;
    if (flown || sf.checks.disagree.length) throw new Error(`the translated world asks a reader to fly (${flown} sim entries) or its sim layer disagrees (${JSON.stringify(sf.checks.disagree.slice(0, 3))}): nothing written`);
    sim = { launches: r.stats.launches, rests: r.stats.rests, agree: sf.checks.agree, engine: back.entities?.["@world"]?.c?.["physics-engine"] ?? null };
  }
  const madeDir = !fs.existsSync(destDir);
  fs.mkdirSync(destDir, { recursive: true });
  const tmp = path.join(destDir, "world.jsonl.tmp");
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, path.join(destDir, "world.jsonl"));
  const touched: Touched = [{ file: path.join(destDir, "world.jsonl"), before: null }];
  try {
    for (const [h, doc] of r.effects ?? []) { const f = path.join(destDir, "blobs", `${h.replace(/[^a-z0-9]/g, "-")}.json`), b = jcs(doc);
      if (`sha256:${sha256(b)}` !== h) throw new Error(`a derived particle effect doesn't hash to its address ${h}`);
      if (!fs.existsSync(f)) { touched.push({ file: f, before: null }); putBlobFile(f, b, h); } }
    const live = openLive(destDir, world, { catalogue: ENGINE_CATALOGUE, scripts: null });
    for (const [h, doc] of r.effects ?? []) if (JSON.stringify(live.getBlob(h)) !== JSON.stringify(JSON.parse(jcs(doc)))) throw new Error(`the stored particle effect ${h} doesn't read back as written`);
    const banned = Object.entries<Any>(back.entities?.["@world"]?.c ?? {}).filter(([k]) => k.startsWith("imported-bans:"));
    if (banned.length) { const modFile = path.join(destDir, "world.mod.jsonl"); touched.push({ file: modFile, before: fs.existsSync(modFile) ? fs.readFileSync(modFile) : null }); const ml = modLogAt(modFile);
      for (const [k, v] of banned) ml.appendMod({ ts: Number.isInteger(v?.ts) ? v.ts : Date.now(), actor: "system", verb: "ban", who: k.slice("imported-bans:".length), ...(v?.reason ? { reason: String(v.reason) } : {}), ...(Number.isSafeInteger(v?.until) ? { until: v.until } : {}), translated: true }); }
    const places = carryPoses(srcDir, destDir, idOfName, touched);
    let claimed: Any = null;
    if (claiming) { const acct = claim!.account;
      let id = dir.idOfSub(acct) ?? Object.entries(planned).find(([, e]) => e.subs.includes(acct))?.[0] ?? null;
      if (!id) { id = stable(acct); planned[id] = { name: String(claim!.name || "someone").slice(0, 64), subs: [acct], kind: "account", since: Date.now() }; }
      const x: Any = operatorRepair(live, id!, "set", { id: "@world", component: `roles:${id}`, value: { role: "owner" } });
      if (!x?.ok) throw new Error(`the claim was refused: ${x?.refused?.code}: ${x?.refused?.reason}`);
      claimed = { id, name: planned[id]?.name ?? dir.nameOf(id) ?? "someone", account: acct.split(":").slice(0, 2).join(":") };
      people.unshift({ name: claimed.name, role: "owner", id, account: claimed.account, from: "claimed: they upgraded it (it had no owner)", claimed: true }); }
    for (const [h, p] of addressed) recordEido(h, p);
    if (!deferIdentities) dir.put(planned);
    return { source, unparsed, planned, people, claimed, effects: [...(r.effects?.keys() ?? [])], identities: Object.keys(planned).length, renamedBlobs, addressed: [...addressed.keys()], stats: r.stats, entries: live.entries.length, worldId: back.worldId, digest: digest(live.state()), ...places, ...(sim ? { sim } : {}) };
  } catch (x) {
    const undone: string[] = [];
    for (const { file, before } of [...touched].reverse()) try { if (before === null) fs.rmSync(file, { force: true }); else fs.writeFileSync(file, before); undone.push(path.basename(file)); } catch { }
    try { const b = path.join(destDir, "blobs"); if (fs.existsSync(b) && !fs.readdirSync(b).length) fs.rmdirSync(b); } catch { }
    if (madeDir) try { if (!fs.readdirSync(destDir).length) fs.rmdirSync(destDir); } catch { }
    const left = touched.map((t) => path.basename(t.file)).filter((f) => !undone.includes(f));
    throw new Error(`${(x as Error)?.message ?? x}. Nothing written (${undone.join(", ")} put back as they were${left.length ? `; NOT put back: ${left.join(", ")}` : ""})`);
  }
}

type Touched = { file: string; before: Buffer | null }[];
function carryPoses(srcDir: string, destDir: string, idOfName: (n: string) => string | undefined, touched: Touched) {
  const oldPoses = path.join(srcDir, "poses.json");
  if (!fs.existsSync(oldPoses)) return { poses: 0, posesDropped: 0 };
  let P: Any;
  try { P = JSON.parse(fs.readFileSync(oldPoses, "utf8")); } catch (x) { return { poses: 0, posesDropped: 0, posesUnread: `poses.json couldn't be read: ${(x as Error).message}` }; }
  const out: Record<string, unknown> = {}; let dropped = 0;
  for (const [n, pose] of Object.entries<Any>(P && typeof P === "object" ? P : {})) { const id = idOfName(n); if (id && pose) out[id] = pose; else dropped++; }
  const n = Object.keys(out).length;
  if (!n) return { poses: 0, posesDropped: dropped };
  const to = path.join(destDir, "poses.json");
  try { const before = fs.existsSync(to) ? fs.readFileSync(to) : null; fs.writeFileSync(to, JSON.stringify(out)); touched.push({ file: to, before }); } catch (x) { return { poses: 0, posesDropped: dropped, posesUnread: `poses.json couldn't be written: ${(x as Error).message}` }; }
  return { poses: n, posesDropped: dropped };
}
