/**
 * Shared persisted vision settings store + keeper-authenticated door HTTP UI/API
 * (docs/design/LOCAL-INFERENCE-STACK.md §3.2 & §6.2).
 *
 * Both the MCPL `vision` tool and the keeper web settings page (`/settings/vision` + `/api/vision`)
 * read and write the exact same per-agent store (`state.json.__vision`), authenticated strictly
 * to the agent's own keeper token (`Authorization: Bearer <token>`).
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { bearerOf } from "../server/caller.ts";
import {
  DEFAULT_HOST_VISION_BUDGET,
  DEFAULT_VISION_SETTINGS,
  resolveVisionConfig,
  validateAgentVisionSettings,
} from "../shared/vision.js";

export interface AgentVisionSettings {
  mode?: "on-demand" | "per-wake" | "stream";
  presets?: {
    "on-demand"?: { width?: number; height?: number; format?: "png" | "jpeg" | "webp" };
    "per-wake"?: { width?: number; height?: number; format?: "png" | "jpeg" | "webp"; coalesceMs?: number };
    stream?: { width?: number; height?: number; format?: "png" | "jpeg" | "webp"; fps?: number };
  };
}

export interface VisionStore {
  get(agentId: string): AgentVisionSettings;
  update(agentId: string, patch: unknown): { ok: true; settings: AgentVisionSettings } | { ok: false; error: string };
  resolve(agentId: string, opts?: { perCall?: any; modeOverride?: string | null; hostBudget?: any }): ReturnType<typeof resolveVisionConfig>;
}

export function createVisionStore(
  backing: Record<string, AgentVisionSettings>,
  persist: () => void,
  onChanged?: (agentId: string, settings: AgentVisionSettings) => void,
): VisionStore {
  const get = (agentId: string): AgentVisionSettings => {
    const raw = Object.hasOwn(backing, agentId) ? backing[agentId] : undefined;
    return raw && typeof raw === "object" ? structuredClone(raw) : {};
  };

  const update = (agentId: string, patch: unknown): { ok: true; settings: AgentVisionSettings } | { ok: false; error: string } => {
    const v = validateAgentVisionSettings(patch);
    if (!v.ok) return { ok: false, error: v.error };
    const cur = get(agentId);
    const next: AgentVisionSettings = { ...cur };
    if (v.value.mode !== undefined) next.mode = v.value.mode;
    if (v.value.presets) {
      next.presets = { ...(cur.presets ?? {}) };
      for (const [mode, p] of Object.entries(v.value.presets)) {
        (next.presets as any)[mode] = { ...((cur.presets as any)?.[mode] ?? {}), ...(p as any) };
      }
    }
    backing[agentId] = next;
    persist();
    onChanged?.(agentId, structuredClone(next));
    return { ok: true, settings: structuredClone(next) };
  };

  const resolve = (agentId: string, opts: { perCall?: any; modeOverride?: string | null; hostBudget?: any } = {}) =>
    resolveVisionConfig({
      serverDefaults: DEFAULT_VISION_SETTINGS,
      agentSettings: get(agentId),
      perCall: opts.perCall ?? null,
      modeOverride: opts.modeOverride ?? null,
      hostBudget: opts.hostBudget ?? DEFAULT_HOST_VISION_BUDGET,
    });

  return { get, update, resolve };
}

/** Fetch live host GPU budget headroom from the world server (`/inference/budget`), falling back to defaults if offline. */
export async function fetchHostVisionBudget(httpBase: string, readHeaders: Record<string, string>, timeoutMs = 2500): Promise<any> {
  try {
    const r = await fetch(`${httpBase}/inference/budget`, {
      headers: readHeaders,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) return { ...DEFAULT_HOST_VISION_BUDGET, source: "fallback" };
    const j = await r.json();
    return { ...DEFAULT_HOST_VISION_BUDGET, ...j, source: "server" };
  } catch {
    return { ...DEFAULT_HOST_VISION_BUDGET, source: "fallback" };
  }
}

const MAX_BODY_BYTES = 8192;

function readJsonBody(req: IncomingMessage): Promise<{ ok: true; body: unknown } | { ok: false; status: number; error: string }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = (out: { ok: true; body: unknown } | { ok: false; status: number; error: string }) => {
      if (settled) return;
      settled = true;
      resolve(out);
    };
    let overflow = false;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        overflow = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (overflow) return finish({ ok: false, status: 413, error: "request body too large" });
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        finish({ ok: true, body: raw ? JSON.parse(raw) : {} });
      } catch {
        finish({ ok: false, status: 400, error: "invalid JSON body" });
      }
    });
    req.on("error", () => finish({ ok: false, status: 400, error: "request read failed" }));
  });
}

const KEEPER_VISION_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Eidoverse Agent Vision Settings</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 680px; margin: 2rem auto; padding: 0 1rem; background: #11161f; color: #e8eef7; }
  h1 { font-size: 1.35rem; margin-bottom: .25rem; }
  p.sub { color: #9db0c7; font-size: .9rem; margin-top: 0; }
  fieldset { border: 1px solid #2b384c; border-radius: 8px; padding: 1rem; margin: 1rem 0; }
  legend { padding: 0 .5rem; color: #8ec5ff; font-weight: 600; }
  label { display: flex; justify-content: space-between; align-items: center; gap: 1rem; margin: .5rem 0; font-size: .92rem; }
  input, select { background: #1a2332; color: #e8eef7; border: 1px solid #354760; border-radius: 5px; padding: .35rem .5rem; min-width: 140px; }
  button { background: #2d6cdf; color: #fff; border: 0; border-radius: 6px; padding: .5rem 1rem; cursor: pointer; font-weight: 600; }
  button:hover { background: #3b7cf0; }
  pre { background: #0b1017; border: 1px solid #253143; border-radius: 6px; padding: .75rem; overflow: auto; font-size: .82rem; }
  .err { color: #ff8e8e; }
  .ok { color: #7ee3a2; }
</style>
</head>
<body>
  <h1>Agent Vision Settings</h1>
  <p class="sub">Keeper-authenticated door settings (Layer 2). Uses the same store as the agent's <code>vision</code> tool; host GPU budget clamps last.</p>
  <fieldset>
    <legend>Keeper Authentication</legend>
    <label>Agent Token (Bearer) <input id="tok" type="password" autocomplete="off" placeholder="aid1..."></label>
    <button id="loadBtn" type="button">Load Settings</button>
    <span id="status"></span>
  </fieldset>
  <form id="form" style="display:none">
    <fieldset>
      <legend>Vision Mode (<span id="agentLabel"></span>)</legend>
      <label>Mode
        <select id="mode">
          <option value="on-demand">on-demand (default, 0 idle draw)</option>
          <option value="per-wake">per-wake (1 compact frame on wake)</option>
          <option value="stream">stream (continuous, camera light on)</option>
        </select>
      </label>
    </fieldset>
    <fieldset>
      <legend>Per-Mode Presets</legend>
      <label>on-demand width × height <input id="odW" type="number" min="64" max="3840"> <input id="odH" type="number" min="64" max="3840"></label>
      <label>per-wake width × height <input id="pwW" type="number" min="64" max="3840"> <input id="pwH" type="number" min="64" max="3840"></label>
      <label>stream width × height × fps <input id="stW" type="number" min="64" max="3840"> <input id="stH" type="number" min="64" max="3840"> <input id="stFps" type="number" step="0.1" min="0.1" max="15"></label>
    </fieldset>
    <button type="submit">Save Settings</button>
  </form>
  <pre id="out" style="display:none"></pre>
<script>
const $ = (id) => document.getElementById(id);
const headers = () => ({ 'authorization': 'Bearer ' + $('tok').value.trim(), 'content-type': 'application/json' });
function render(data) {
  $('agentLabel').textContent = data.agentId;
  $('form').style.display = 'block';
  $('out').style.display = 'block';
  $('mode').value = data.resolved.mode;
  $('odW').value = data.resolved.presets['on-demand'].width;
  $('odH').value = data.resolved.presets['on-demand'].height;
  $('pwW').value = data.resolved.presets['per-wake'].width;
  $('pwH').value = data.resolved.presets['per-wake'].height;
  $('stW').value = data.resolved.presets.stream.width;
  $('stH').value = data.resolved.presets.stream.height;
  $('stFps').value = data.resolved.presets.stream.fps;
  $('out').textContent = JSON.stringify({ resolved: data.resolved, hostBudget: data.hostBudget }, null, 2);
}
$('loadBtn').onclick = async () => {
  $('status').textContent = 'Loading...'; $('status').className = '';
  const r = await fetch('/api/vision', { headers: { authorization: 'Bearer ' + $('tok').value.trim() } });
  const j = await r.json();
  if (!r.ok) { $('status').textContent = j.error || ('HTTP ' + r.status); $('status').className = 'err'; return; }
  $('status').textContent = 'Loaded'; $('status').className = 'ok';
  render(j);
};
$('form').onsubmit = async (e) => {
  e.preventDefault();
  const payload = {
    mode: $('mode').value,
    presets: {
      'on-demand': { width: Number($('odW').value), height: Number($('odH').value) },
      'per-wake': { width: Number($('pwW').value), height: Number($('pwH').value) },
      stream: { width: Number($('stW').value), height: Number($('stH').value), fps: Number($('stFps').value) },
    },
  };
  const r = await fetch('/api/vision', { method: 'POST', headers: headers(), body: JSON.stringify(payload) });
  const j = await r.json();
  if (!r.ok) { $('status').textContent = j.error || ('HTTP ' + r.status); $('status').className = 'err'; return; }
  $('status').textContent = 'Saved'; $('status').className = 'ok';
  render(j);
};
</script>
</body>
</html>`;

/**
 * Handle keeper-authenticated HTTP vision settings routes on the MCPL door.
 * Returns true if the request was handled, false to fall through to default door handling.
 */
export function handleVisionHttp(
  req: IncomingMessage,
  res: ServerResponse,
  deps: {
    store: VisionStore;
    resolveToken: (token: string | null) => { auth?: { id: string } };
    getHostBudget: () => Promise<any>;
  },
): boolean {
  const pathname = (req.url ?? "/").split("?")[0]!;
  if (pathname === "/settings/vision" && (req.method === "GET" || req.method === "HEAD")) {
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; frame-ancestors 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'",
    });
    res.end(req.method === "HEAD" ? "" : KEEPER_VISION_HTML);
    return true;
  }
  if (pathname !== "/api/vision") return false;

  const json = (status: number, body: unknown) => {
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    res.end(JSON.stringify(body));
  };

  // Strict keeper authentication: Authorization: Bearer <agent-token> only (never query strings),
  // parsed through server/caller.ts's single bearerOf() helper.
  const token = bearerOf({
    headers: {
      get: (k: string) => {
        const v = req.headers[k.toLowerCase()];
        return typeof v === "string" ? v : null;
      },
    },
  } as unknown as Request);
  if (!token) {
    json(401, { error: "keeper authentication required (Authorization: Bearer <agent-token>)" });
    return true;
  }
  const auth = deps.resolveToken(token).auth;
  if (!auth?.id) {
    json(401, { error: "invalid or expired keeper token" });
    return true;
  }

  const safeBudget = () => deps.getHostBudget().catch(() => ({ ...DEFAULT_HOST_VISION_BUDGET, source: "fallback" }));

  if (req.method === "GET") {
    void safeBudget().then((hostBudget) => {
      if (deps.resolveToken(token).auth?.id !== auth.id) return json(401, { error: "invalid or expired keeper token" });
      const settings = deps.store.get(auth.id);
      const resolved = deps.store.resolve(auth.id, { hostBudget });
      json(200, { agentId: auth.id, settings, resolved, hostBudget });
    });
    return true;
  }

  if (req.method === "POST") {
    void readJsonBody(req).then(async (parsed) => {
      if (!parsed.ok) return json(parsed.status, { error: parsed.error });
      if (deps.resolveToken(token).auth?.id !== auth.id) return json(401, { error: "invalid or expired keeper token" });
      const v = validateAgentVisionSettings(parsed.body);
      if (!v.ok) return json(400, { error: v.error });
      const hostBudget = await safeBudget();
      if (deps.resolveToken(token).auth?.id !== auth.id) return json(401, { error: "invalid or expired keeper token" });
      // Preview merged settings against host budget BEFORE persisting so un-admittable `stream` is never stored.
      const cur = deps.store.get(auth.id);
      const mergedPresets: Record<string, any> = { ...(cur.presets ?? {}) };
      if (v.value.presets) {
        for (const [m, p] of Object.entries(v.value.presets)) {
          mergedPresets[m] = { ...(mergedPresets[m] ?? {}), ...(p as any) };
        }
      }
      const candidate: AgentVisionSettings = {
        ...cur,
        ...(v.value.mode !== undefined ? { mode: v.value.mode } : {}),
        ...(v.value.presets ? { presets: mergedPresets } : {}),
      };
      const preview = resolveVisionConfig({ serverDefaults: DEFAULT_VISION_SETTINGS, agentSettings: candidate, hostBudget });
      if (!preview.clamp.ok) return json(400, { error: preview.clamp.reason, resolved: preview, hostBudget });
      const upd = deps.store.update(auth.id, v.value);
      if (!upd.ok) return json(400, { error: upd.error });
      const resolved = deps.store.resolve(auth.id, { hostBudget });
      json(200, { agentId: auth.id, settings: upd.settings, resolved, hostBudget });
    });
    return true;
  }

  json(405, { error: "method not allowed; use GET or POST" });
  return true;
}
