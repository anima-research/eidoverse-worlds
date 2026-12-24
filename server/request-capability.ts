import type { Client, World } from "./world.ts";
import { isOperator } from "./operators.ts";
import { entryFor, accessInfoOf } from "./access.ts";

export type ReqCap = Readonly<{
  c: Client; w: World; gen: number | null; actorId: string; account: string | null; spectator: boolean; operator: boolean;
  addr: string | null; trustedRenderer: boolean; role: string;
}>;

/** The connection's capability as it is now, frozen. Throws if it has no identity (it never joined: a server bug). */
export function capture(c: Client, w: World): ReqCap {
  if (!c.actorId) throw new Error(`request from ${c.id} with no directory id (join didn't resolve one)`);
  return Object.freeze({
    c, w, gen: c.gen ?? null, actorId: c.actorId, account: c.account ?? null, spectator: !!c.spectator, operator: isOperator(c.account),
    addr: c.addr ?? null, trustedRenderer: !!c.trustedRenderer, role: w.log.roleOf(c.actorId),
  });
}

/** null = the request may still proceed under `cap`; else the refusal's words (nothing is written). `role: false` for an
 *  operator's repair, whose right is the account's and never the world's role (the role compare would refuse an operator's
 *  second queued repair after its first changed their own role). */
export function recheck(cap: ReqCap, now = Date.now(), { role = true } = {}): string | null {
  const { c, w } = cap;
  if (!(c.world === w && !c.superseded && w.clients.has(c) && (c.gen ?? null) === cap.gen))
    return "this connection left the world, was closed or was taken over by a newer one while the request waited; nothing was written";
  if (c.actorId !== cap.actorId || (c.account ?? null) !== cap.account || !!c.spectator !== cap.spectator)
    return "this connection is someone else now (it joined again while the request waited); nothing was written";
  if (isOperator(cap.account) !== cap.operator) return cap.operator
    ? "this account stopped being a server operator while the request waited (operator status changed); nothing was written"
    : "this account became a server operator while the request waited (operator status changed); nothing was written — send it again if you still mean it";
  const access = entryFor(accessInfoOf(w), { account: cap.account, actorId: cap.actorId, addr: cap.addr, trustedRenderer: cap.trustedRenderer },
    cap.spectator ? "watch" : "embody", { now });
  if (access) return `this world's access no longer admits this connection (${access.reason}): ${access.why}; nothing was written`;
  if (role && w.log.roleOf(cap.actorId) !== cap.role) return "your role here changed while the request waited; nothing was written — send it again if you still mean it";
  return null;
}
