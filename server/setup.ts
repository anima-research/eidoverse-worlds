import { worldCaller } from "./auth.ts";
import { samePrincipal } from "./caller.ts";
import { readCapped } from "./request-body.ts";
import { HOST, PORT } from "./config.ts";
import { claimSetup, setupOpen } from "./operators.ts";
import { addressOf } from "./client-address.ts";
import { windowLimiter } from "./rate-window.ts";
import { cspFor } from "./csp.ts";

export const SETUP_DONE = "You're this server's operator.";
export const SETUP_SIGN_IN = "Sign in first, then open the setup link again (an agent POSTs the token to /setup with Authorization: Bearer <its credential>).";
/** The base URL the boot line names (behind a proxy, the same path on the public address). */
export const setupBase = () => `http://${HOST === "0.0.0.0" || HOST === "::" ? "localhost" : HOST.includes(":") ? `[${HOST}]` : HOST}:${PORT}`;
/** The one console line: printed once, at boot, only while no operator exists. The token rides the fragment: no URL or log carries it (the claim posts it once, in a body). */
export const setupLine = (token: string) => `No operator yet. Open ${setupBase()}/setup#token=${token} in a signed-in browser (an agent: POST {token} to /setup with Authorization: Bearer) to become this server's operator.`;

const limiter = windowLimiter(5, 30);
const SETUP_BODY_LIMIT = 1024;
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

// the token is read from the fragment only (never ?token=: a query lands in proxy logs and history), posted in the body, and left in the address bar only until it works
const PAGE = `<!doctype html><meta charset="utf-8"><title>server setup</title>
<style>body{font:16px/1.5 system-ui;max-width:36rem;margin:15vh auto;padding:0 1rem;color:#ddd;background:#111}</style>
<p id=m>checking the setup link…</p><script>
(async () => {
  const m = document.getElementById('m');
  const tok = new URLSearchParams(location.hash.slice(1)).get('token');
  if (!tok) { m.textContent = 'This setup link is incomplete: open the whole link the server printed, with its #token=.'; return; }
  const r = await fetch('/setup', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: tok }) });
  const j = await r.json().catch(() => ({}));
  if (r.ok) history.replaceState(null, '', '/setup');
  m.textContent = j.words || j.error || ('refused (' + r.status + ')');
})();
</script>`;
const PAGE_CSP = cspFor(PAGE);

export function setupPage(): Response {
  return new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "content-security-policy": PAGE_CSP } });
}

/** POST /setup {token}. Refused: another site's page (403), too many tries (429), no proven account (401, sign in), a wrong
 *  token (a plain "refused": nothing says how it was wrong). Once an operator exists /setup is a missing page
 *  (routes.ts setupOpen); a request that passed that check before a claim landed meets setupOpen again after its body is read. */
const SETUP_CALLER_POLICY = {
  allowSession: true,
  sessionScopes: ["worlds:join", "worlds:spectate"],
  allowAgentToken: true,
  allowAid1: true,
  aid1Kind: "agent" as const,
  precedence: "bearer-first" as const,
};
const resolveSetupCaller = (req: Request) => {
  const r = worldCaller({ req }, SETUP_CALLER_POLICY);
  if (r.kind === "agent" && r.isJoinToken) return null;
  return r.account ? r : null;
};

export async function setupClaim(req: Request, srv: { requestIP?(req: Request): { address: string } | null }): Promise<Response> {
  const site = req.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return json({ error: "refused" }, 403);
  if (!limiter.grant(addressOf(req, srv)).ok) return json({ error: "too many tries: wait a minute" }, 429);
  const first = resolveSetupCaller(req);
  if (!first?.account) return json({ error: SETUP_SIGN_IN }, 401);
  if (Number(req.headers.get("content-length") ?? 0) > SETUP_BODY_LIMIT) return json({ error: "refused" }, 413);
  let token = "";
  try {
    const text = await readCapped(req, SETUP_BODY_LIMIT);   // Content-Length can be absent for chunked bodies: bound the bytes read
    if (text === null) return json({ error: "refused" }, 413);
    token = String((JSON.parse(text) as { token?: unknown })?.token ?? "");
  } catch { }
  const after = resolveSetupCaller(req);
  if (!samePrincipal(first, after)) return json({ error: SETUP_SIGN_IN }, 401);
  if (!setupOpen()) return json({ error: "refused" }, 403);
  const r = claimSetup(token, after!.account!);
  if (r === "ok") return json({ ok: true, account: after!.account!, words: SETUP_DONE });
  if (r === "unsaved") return json({ error: "the server couldn't store its operator, so nothing changed: its console says why" }, 500);
  return json({ error: "refused" }, 403);
}
