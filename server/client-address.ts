const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
export const TRUSTED_PROXIES: ReadonlySet<string> = new Set([...LOOPBACK, ...String(process.env.TRUSTED_PROXIES ?? "").split(",").map((s) => s.trim()).filter(Boolean)]);
export const isTrustedProxy = (peer: string | null | undefined, trusted: ReadonlySet<string> = TRUSTED_PROXIES) => !!peer && trusted.has(peer);
/** Which header the trusted proxy writes the client's address into: X-Real-IP (deploy/nginx-eidoverse.conf, the README's setup,
 *  the default) or X-Forwarded-For (PROXY_ADDRESS_HEADER=x-forwarded-for). Only that one is read, because a proxy passes the
 *  other through as the client sent it. */
export const PROXY_ADDRESS_HEADER: "x-real-ip" | "x-forwarded-for" = String(process.env.PROXY_ADDRESS_HEADER ?? "").toLowerCase() === "x-forwarded-for" ? "x-forwarded-for" : "x-real-ip";
/** The address a request comes from: the one the trusted proxy wrote (PROXY_ADDRESS_HEADER) when the socket peer is a trusted
 *  proxy, else the socket peer itself; "?" when neither is known. Pure given its inputs. */
export function clientAddress(req: { headers: { get(h: string): string | null } }, peer: string | null | undefined, trusted: ReadonlySet<string> = TRUSTED_PROXIES, header: "x-real-ip" | "x-forwarded-for" = PROXY_ADDRESS_HEADER): string {
  if (isTrustedProxy(peer, trusted)) {
    if (header === "x-real-ip") { const real = req.headers.get("x-real-ip")?.trim(); if (real) return real; }
    else {
      // the client controls the left end; the address is the rightmost hop that isn't one of our trusted proxies
      const hops = (req.headers.get("x-forwarded-for") ?? "").split(",").map((h) => h.trim()).filter(Boolean);
      for (let i = hops.length - 1; i >= 0; i--) if (!trusted.has(hops[i]!)) return hops[i]!;
    }
  }
  return peer || "?";
}
/** Whether an address (clientAddress) is this machine's own. A proxy here has to pass its visitors' address on, or they all are. */
export const onThisMachine = (address: string) => LOOPBACK.has(address);
/** The headers our agent server sends to pass a guest's address on, as a proxy does; believed only from a trusted proxy (above).
 *  Both are sent, since the world server reads whichever PROXY_ADDRESS_HEADER names. */
export const addressHeaders = (address: string): Record<string, string> => address && address !== "?" ? { "x-real-ip": address, "x-forwarded-for": address } : {};
export const addressOf = (req: Request, srv: { requestIP?(req: Request): { address: string } | null } | null | undefined) => clientAddress(req, srv?.requestIP?.(req)?.address ?? null);
