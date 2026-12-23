import fs from "node:fs";
import path from "node:path";
import { WORLDS_DIR, BACKUPS_DIR, OPT_DIR, ROOT } from "./config.ts";
import { worldCaller } from "./auth.ts";
import { isOperator } from "./operators.ts";
import { type OldWorldKind, forOperator } from "./old-worlds.ts";
import { worldStatusFor, unavailable } from "./access.ts";
import { caseConflictOperatorText } from "./role-conflict.ts";
import { OLD_FORMAT_DOC } from "../shared/old-format.js";
import { escapedText } from "../shared/protocol/names.js";
import type { Client } from "./world.ts";
import { runOneShot, FORCED } from "./one-shot.ts";
import { detach } from "./detach.ts";

type Any = any;
type Ctx = { c: Client; ws: { send(d: string): void } };

/** The account a connection proves without a join, and its credential's name: its live session (by sid), else an agent credential in the message. Never a typed name. */
export function provenWho(c: Client, msg: Any): { account: string; name: string } | null {
  if (c.sid) {
    const s = worldCaller({ sid: c.sid }, { allowSession: true }).session;
    return s?.sub ? { account: s.sub, name: s.name ?? "" } : null;
  }
  const tok = String(msg?.agentToken ?? "");
  if (!tok) return null;
  const a = worldCaller({ token: tok }, { allowAgentToken: true, allowAid1: true, aid1Kind: "agent" });
  return a.kind === "agent" && a.account ? { account: a.account, name: a.name ?? "" } : null;
}
export const provenAccount = (c: Client, msg: Any): string | null => provenWho(c, msg)?.account ?? null;

/** The refusal an old-format world's join carries beside its words (docs/reference/WIRE.md 4005). `owner`: how the caller was recognised as its owner. */
export function oldFormatRefused(kind: OldWorldKind, reason: string, operator: boolean, owner: "bound" | "name" | null = null) {
  return { code: "old-format", reason, doc: OLD_FORMAT_DOC, upgrade: kind === "translatable" ? "operator-or-owner" : "operator-cli", operator,
    may: kind === "translatable" && (operator || !!owner), ...(owner && kind === "translatable" ? { owner } : {}) };
}


const CLI = path.join(ROOT, "tools", "world.ts");
const CLI_MS = 10 * 60_000;
async function runCli(args: string[], extra: Record<string, string> = {}, label = "") {
  const r = await runOneShot([process.execPath, CLI, ...args], { cwd: ROOT, env: { ...process.env, WORLDS_DIR, BACKUPS_DIR, OPT_DIR, ...extra }, guardMs: CLI_MS, label: `upgrade ${label}` });
  return { ...r, stopped: r.end === "timed out" };
}
const tagged = (out: string, tag: string): Any => { const l = out.split("\n").find((x) => x.startsWith(`${tag} `)); try { return l ? JSON.parse(l.slice(tag.length + 1)) : null; } catch { return null; } };

type Owner = { recognised: "bound" | "name" | null; owner?: string; ownerless: boolean; why?: string };

const RATE_N = 6, RATE_MS = 10 * 60_000;
const running = new Set<string>(), recent = new Map<string, number[]>();

async function takeUpgrade({ c, ws }: Ctx, msg: Any, type: string, shape?: () => [string, string] | null) {
  const id = msg.id ?? null;
  const refuse = (code: string, reason: string, fix?: string) => { ws.send(JSON.stringify({ type, id, ok: false, refused: { code, reason, ...(fix ? { fix } : {}) } })); return null; };
  const who = provenWho(c, msg), account = who?.account ?? null, operator = isOperator(account);
  const world = String(msg.world ?? "");
  const unavailableHere = () => { const u = unavailable(world.slice(0, 64)); return refuse(u.code, u.message); };
  if (!account) return unavailableHere();
  const bad = shape?.(); if (bad) return refuse("shape", bad[0], bad[1]);
  const now = Date.now(), mine = (recent.get(account) ?? []).filter((t) => now - t < RATE_MS);
  if (mine.length >= RATE_N) return refuse("rate", `at most ${RATE_N} upgrade requests in ${RATE_MS / 60_000} minutes`, "try again later");
  recent.set(account, [...mine, now]);
  const status = await worldStatusFor(world, { account }, who);
  const whoAfter = provenWho(c, msg);
  if (!whoAfter || whoAfter.account !== account) return unavailableHere();
  const operatorNow = isOperator(whoAfter.account);
  if (status.kind === "case-conflict") return operatorNow ? refuse("case-conflict", caseConflictOperatorText(world, status.siblings)) : unavailableHere();
  if (status.kind !== "old") return operatorNow ? refuse("not-old", `there is no world saved in an older format called "${world.slice(0, 64)}" here`) : unavailableHere();
  const old = status.old; const owner = status.owner ? { recognised: status.owner, owner: status.ownerName, ownerless: false } as Owner : null;
  if (old.kind !== "translatable") return refuse("cli", `"${world}" was saved before this protocol's names changed; it is re-translated from its original old log on the command line (the boot notice gives the commands): ${OLD_FORMAT_DOC}`);
  if (running.has(world)) return refuse("busy", `"${world}" is already being reviewed or upgraded`, "wait for that to finish");
  running.add(world);
  const as = operatorNow ? "operator" : `owner (${owner!.recognised})`;
  return { id, world, account: whoAfter.account, name: whoAfter.name ?? "", refuse, as, owner: owner?.recognised ? { recognised: owner.recognised, name: owner.owner } : null };
}
const claimEnv = (a: { account: string; name: string }) => ({ EIDO_UPGRADER_ACCOUNT: a.account, EIDO_UPGRADER_NAME: a.name });

export const UPGRADE_MESSAGES: Record<string, (ctx: Ctx, msg: Any) => void> = {
  "world-upgrade-review": (ctx, msg) => {
    const type = "world-upgrade-review"; detach(takeUpgrade(ctx, msg, type).then((a) => { if (!a) return;
    return runCli(["translate", "--dry-run", "--no-founder-key", "--claim", "--json", "--", a.world], claimEnv(a), `review ${a.world}`).then((r) => {
      const got = r.accepted ? tagged(r.out, "report-json") : null;
      if (!got) { a.refuse("failed", `the dry run didn't finish${r.accepted ? "" : ` (${r.why})`}: ${(r.err || r.out).trim().slice(-1200)}`); return; }
      console.log(`[upgrade] ${a.world}: reviewed by ${a.account} as ${a.as} (report ${got.hash}${got.report?.refused ? ", refused" : ""})${r.receipt ? `; ${FORCED}` : ""}`);
      if (got.report?.ownerWarning) console.log(`[upgrade] WARNING ${a.world}: ${forOperator(escapedText(got.report.ownerWarning), WORLDS_DIR)}`);
      ctx.ws.send(JSON.stringify({ type, id: a.id, ok: true, world: a.world, report: got.report, hash: got.hash, ...(a.owner ? { owner: a.owner } : {}), ...(got.report?.ownerWarning ? { warning: got.report.ownerWarning } : {}) }));
    }).catch((x) => a.refuse("failed", String(x?.message ?? x))).finally(() => running.delete(a.world)); }), type);
  },
  "world-upgrade": (ctx, msg) => {
    const type = "world-upgrade";
    const approved = String(msg.approved ?? "");
    const shape = (): [string, string] | null => /^[0-9a-f]{64}$/.test(approved) ? null : ["approved must be the reviewed report's hash (64 hex)", "review the upgrade first"];
    detach(takeUpgrade(ctx, msg, type, shape).then((a) => { if (!a) return;
    return runCli(["translate", "--no-founder-key", "--operator-only-no-owner", "--claim", "--approved", approved, "--json", "--", a.world], claimEnv(a), `apply ${a.world}`).then((r) => {
      const got = r.accepted && r.code === 0 ? tagged(r.out, "result-json") : null;
      const said = `${r.err}\n${r.out}`.trim();
      if (!got && (!r.accepted || r.code !== 1)) { const how = r.stopped ? `ran past ${CLI_MS / 60_000} min and was stopped` : !r.accepted ? `ended without an answer that can be trusted (${r.why})` : `stopped (exit ${r.code})`;
        a.refuse("interrupted", `the upgrade ${how}; it may be half done: ${said.slice(-1200)}`); console.log(`[upgrade] ${a.world}: upgrade by ${a.account} stopped (${r.stopped ? "timeout" : !r.accepted ? r.why : `exit ${r.code}`})`); return; }
      if (!got) { const stale = /is not the one that was approved/.test(said);
        a.refuse(stale ? "stale" : "refused", said.slice(-1500), stale ? "reload the page and review the upgrade again" : undefined); console.log(`[upgrade] ${a.world}: upgrade by ${a.account} refused${r.receipt ? `; ${FORCED}` : ""}`); return; }
      console.log(`[upgrade] ${a.world}: upgraded by ${a.account} as ${a.as} (report ${got.report}); backup ${got.backup}${got.claimed ? `; it had no owner: ${a.account} claimed it` : ""}${r.receipt ? `; ${FORCED}` : ""}`);
      if (got.ownerWarning) console.log(`[upgrade] WARNING ${a.world}: ${forOperator(escapedText(got.ownerWarning), WORLDS_DIR)}`);
      if (got.oracleWarning) console.log(`[upgrade] WARNING ${a.world}: ${escapedText(String(got.oracleWarning))}`);
      ctx.ws.send(JSON.stringify({ type, id: a.id, ok: true, world: a.world, backup: got.backup, report: got.report, rollback: got.rollback, people: got.people ?? [],
        ...(a.owner ? { owner: a.owner } : {}), ...(got.claimed ? { claimed: true, owned: "You're now this world's owner." } : {}), ...(got.ownerWarning ? { warning: got.ownerWarning } : {}) }));
    }).catch((x) => a.refuse("failed", String(x?.message ?? x))).finally(() => running.delete(a.world)); }), type);
  },
};
