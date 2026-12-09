// server/collided.ts — a COLLIDED log (PROTOCOL §7): one whose role-defs ever gave basic or guest a custom rank, or was
// redacted. Its stored role words can't be read safely, so it isn't served; nothing is deleted. The index detects it (worldindex.ts readDoor).
import { opsOf } from "../shared/protocol/fold.js";
import { collidingIn } from "../shared/protocol/roles.js";

/** Stands for a role-defs value that was redacted: it can't be checked, so it counts as collided. */
export const REDACTED = "(redacted)";
/** The taken ids an entry's role-defs writes define as the world's own role, per op, raw; REDACTED for a redacted one. */
export function collidedBy(e: any): string[] {
  if (e?.kind !== "change") return [];
  let ops: any[] = []; try { ops = opsOf(e); } catch { return []; }
  return ops.flatMap((o: any) => (o?.op === "set" && o.id === "@world" && o.comp === "role-defs" ? (o.stripped ? [REDACTED] : collidingIn(o.value)) : []));
}
const meaning = (id: string) => (id === "basic" ? "'basic' has been the name of the lowest built-in role" : "'guest' has been a reserved word");
/** Why, in words: whole sentences. */
export const collidedWhy = (ids: string[]) => {
  const own = ids.filter((x) => x !== REDACTED), out: string[] = [];
  if (own.length) out.push(`Before 2026-12-06 it made its own role called '${own[0]}'${own.length > 1 ? ` (and ${own.slice(1).map((x) => `'${x}'`).join(", ")})` : ""}. Since then, ${meaning(own[0])}, so the roles this world saved can't be read safely.`);
  if (ids.includes(REDACTED)) out.push("A change to its roles was redacted from its log, so the roles this world saved can't be checked.");
  return out.join(" ");
};
/** What anyone trying to join is told. */
export const collidedVisitorText = (name: string, ids: string[]) => `The world "${name}" can't open on this server. ${collidedWhy(ids)} Nothing is lost: its log is kept as it was. To fix it, whoever runs this server can ask for an offline repair.`;
/** The boot notice's line for one such world. */
export const collidedBootLine = (name: string, ids: string[]) => `[boot] world "${name}" is NOT being served (PROTOCOL §7). ${collidedWhy(ids)} Nothing is deleted. Keep its directory as it is, and ask the Eidoverse maintainers for an offline repair (an issue on eidoverse-worlds).`;
