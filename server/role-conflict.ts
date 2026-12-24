// server/role-conflict.ts — a role-conflict log (PROTOCOL §7): one whose role-defs ever gave basic, guest or member a custom rank, or was
// redacted. Its stored role words can't be read safely, so it isn't served; nothing is deleted. The index detects it (world-index.ts readAccess).
import { COLLIDING, collidingIn } from "../shared/protocol/roles.js";

/** Stands for a role-defs value that was redacted: it can't be checked, so it counts as a role conflict. */
export const REDACTED_ID = "(redacted)";
/** The taken ids one op defines as the world's own role: a set of @world.role-defs, read raw; REDACTED_ID when its value
 *  was redacted (the caller says, from the fold's own redaction parser: fold.js redactedOpsIn). */
export const roleConflictBy = (o: any, redacted: boolean): string[] =>
  o?.op === "set" && o.id === "@world" && o.comp === "role-defs" ? (redacted ? [REDACTED_ID] : collidingIn(o.value)) : [];
const quoted = (xs: string[]) => xs.map((x) => `'${x}'`);
const and = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
/** Why, in words: whole sentences, every id said with what it has meant since (roles.js COLLIDING), grouped by the day it changed. */
export const roleConflictWhy = (ids: string[]) => {
  const by = new Map<string, string[]>(), out: string[] = [];
  for (const id of ids) if (id !== REDACTED_ID) { const since = (COLLIDING as any)[id]?.since ?? "now"; by.set(since, [...(by.get(since) ?? []), id]); }
  for (const [since, own] of by) {
    const now = own.map((id) => `'${id}' has been ${(COLLIDING as any)[id]?.now ?? "a word with another meaning"}`);
    out.push(`Before ${since} it made its own role${own.length > 1 ? "s" : ""} called ${and(quoted(own))}. Since then, ${and(now)}, so the roles this world saved can't be read safely.`);
  }
  if (ids.includes(REDACTED_ID)) out.push("A change to its roles was redacted from its log, so the roles this world saved can't be checked.");
  return out.join(" ");
};
/** What anyone trying to join is told. */
export const roleConflictVisitorText = (name: string, ids: string[]) => `The world "${name}" can't open on this server. ${roleConflictWhy(ids)} Nothing is lost: its log is kept as it was. To fix it, whoever runs this server can ask for an offline repair.`;
/** The boot notice's line for one such world. */
export const roleConflictBootLine = (name: string, ids: string[]) => `[boot] world "${name}" is NOT being served (PROTOCOL §7). ${roleConflictWhy(ids)} Nothing is deleted. Keep its directory as it is, and ask the Eidoverse maintainers for an offline repair (an issue on eidoverse-worlds).`;

const dquoted = (xs: string[]) => xs.map((x) => `"${x}"`);
/** Why a case-conflict world isn't served, and how an operator resolves it (nothing is deleted). */
export const caseConflictOperatorText = (name: string, siblings: string[]) =>
  `The world "${name}" is not being served because multiple directories share the same name ignoring case (${and(dquoted(siblings))}). ${siblings.length === 2 ? "Neither is" : "None are"} served and nothing was deleted. Rename or move/archive one directory so world names are unique ignoring case, then restart the server.`;
/** The boot notice's line for one case-conflicting group of world directories. */
export const caseConflictBootLine = (siblings: string[]) =>
  `[boot] worlds ${and(dquoted(siblings))} are NOT being served: their names differ only in letter case. ${siblings.length === 2 ? "Neither is" : "None are"} served and nothing was deleted. Rename or move/archive one directory so world names are unique ignoring case, then restart the server.`;
