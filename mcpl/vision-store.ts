/**
 * Persisted per-agent vision settings store (`state.json.__vision`) and host budget fetch helper
 * (docs/design/LOCAL-INFERENCE-STACK.md §3.2).
 */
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

/** Merge a validated vision settings patch onto existing per-agent settings without clobbering sibling modes/fields. */
export function mergeVisionSettings(cur: AgentVisionSettings, patch: AgentVisionSettings): AgentVisionSettings {
  const next: AgentVisionSettings = { ...cur };
  if (patch.mode !== undefined) next.mode = patch.mode;
  if (patch.presets) {
    next.presets = { ...(cur.presets ?? {}) };
    for (const [mode, p] of Object.entries(patch.presets)) {
      (next.presets as any)[mode] = { ...((cur.presets as any)?.[mode] ?? {}), ...(p as any) };
    }
  }
  return next;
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
    const next = mergeVisionSettings(get(agentId), v.value);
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
