/**
 * Shared agent vision configuration, resolution/format normalization, 3-layer override merge,
 * GPU budget clamping, and vision token-cost estimation (docs/design/LOCAL-INFERENCE-STACK.md).
 *
 * Pure ES module (zero DOM, zero server imports) shared across server, client, and MCPL server.
 */

export const VISION_MODES = Object.freeze(["on-demand", "per-wake", "stream"]);
export const VISION_FORMATS = Object.freeze(["png", "jpeg", "webp"]);
export const MIN_VISION_DIM = 64;
export const MAX_VISION_DIM = 3840;
export const MAX_VISION_PIXELS = 8_388_608; // matches server/screenshots.ts PNG/JPEG/WebP ceiling
export const DEFAULT_WAKE_COALESCE_MS = 2000;
export const MIN_STREAM_FPS = 0.1;
export const MAX_STREAM_FPS_CEILING = 15;

/** Server-wide default presets (Layer 1 — works with zero per-agent setup). */
export const DEFAULT_VISION_SETTINGS = Object.freeze({
  mode: "on-demand",
  presets: Object.freeze({
    "on-demand": Object.freeze({ width: 960, height: 540, format: "png" }),
    "per-wake": Object.freeze({ width: 960, height: 540, format: "jpeg", coalesceMs: DEFAULT_WAKE_COALESCE_MS }),
    stream: Object.freeze({ width: 640, height: 360, format: "jpeg", fps: 1 }),
  }),
});

/** Default host GPU-budget ceilings when no explicit host budget is configured. */
export const DEFAULT_HOST_VISION_BUDGET = Object.freeze({
  gpu: true,
  allowSoftwareStream: false,
  maxWidth: 1920,
  maxHeight: 1080,
  maxStreamFps: 5,
  softwareMaxWidth: 640,
  softwareMaxHeight: 360,
  softwareMaxStreamFps: 0.5,
});

/** Round a positive finite number to the nearest even integer within [min, max]. */
export function evenDim(n, min = MIN_VISION_DIM, max = MAX_VISION_DIM) {
  const clamped = Math.max(min, Math.min(max, Number(n)));
  let v = Math.round(clamped / 2) * 2;
  if (v < min) v = Math.ceil(min / 2) * 2;
  if (v > max) v = Math.floor(max / 2) * 2;
  return v;
}

/**
 * Normalize a `{ width?, height?, format?, fps?, coalesceMs? }` preset or per-call request.
 * Per §6.1: when ONLY `width` is supplied, `height` derives from 16:9 (rounded to even pixels);
 * when ONLY `height` is supplied, `width` derives from 16:9 (rounded to even pixels).
 */
export function normalizeVisionPreset(raw, fallback, { allowFps = false, allowCoalesce = false } = {}) {
  const src = raw && typeof raw === "object" ? raw : {};
  const hasW = typeof src.width === "number" && Number.isFinite(src.width) && src.width > 0;
  const hasH = typeof src.height === "number" && Number.isFinite(src.height) && src.height > 0;
  let width = fallback.width;
  let height = fallback.height;
  if (hasW && hasH) {
    width = evenDim(src.width);
    height = evenDim(src.height);
  } else if (hasW) {
    width = evenDim(src.width);
    height = evenDim((width * 9) / 16);
  } else if (hasH) {
    height = evenDim(src.height);
    width = evenDim((height * 16) / 9);
  }
  if (width * height > MAX_VISION_PIXELS) {
    const scale = Math.sqrt(MAX_VISION_PIXELS / (width * height));
    width = evenDim(width * scale);
    height = evenDim(height * scale);
  }
  const rawFmt = typeof src.format === "string" ? src.format.toLowerCase() : "";
  const format = VISION_FORMATS.includes(rawFmt) ? rawFmt : fallback.format;
  const out = { width, height, format };
  if (allowFps) {
    const rawFps = typeof src.fps === "number" && Number.isFinite(src.fps) && src.fps > 0 ? src.fps : fallback.fps;
    out.fps = Math.round(Math.max(MIN_STREAM_FPS, Math.min(MAX_STREAM_FPS_CEILING, rawFps)) * 100) / 100;
  }
  if (allowCoalesce) {
    const rawC = typeof src.coalesceMs === "number" && Number.isFinite(src.coalesceMs) && src.coalesceMs >= 0
      ? src.coalesceMs : (fallback.coalesceMs ?? DEFAULT_WAKE_COALESCE_MS);
    out.coalesceMs = Math.round(Math.max(0, Math.min(30_000, rawC)));
  }
  return out;
}

/** Validate & sanitize a partial persisted agent vision settings object (returns `{ ok, value }` or `{ ok: false, error }`). */
export function validateAgentVisionSettings(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "vision settings must be an object" };
  }
  const out = {};
  if (raw.mode !== undefined) {
    if (typeof raw.mode !== "string" || !VISION_MODES.includes(raw.mode)) {
      return { ok: false, error: `mode must be one of: ${VISION_MODES.join(", ")}` };
    }
    out.mode = raw.mode;
  }
  if (raw.presets !== undefined) {
    if (!raw.presets || typeof raw.presets !== "object" || Array.isArray(raw.presets)) {
      return { ok: false, error: "presets must be an object keyed by mode" };
    }
    const presets = {};
    for (const [k, v] of Object.entries(raw.presets)) {
      if (!VISION_MODES.includes(k)) {
        return { ok: false, error: `unknown vision mode preset "${k}"; expected one of: ${VISION_MODES.join(", ")}` };
      }
      if (!v || typeof v !== "object" || Array.isArray(v)) {
        return { ok: false, error: `preset "${k}" must be an object` };
      }
      if (v.width !== undefined && (typeof v.width !== "number" || !Number.isFinite(v.width) || v.width < MIN_VISION_DIM || v.width > MAX_VISION_DIM)) {
        return { ok: false, error: `${k}.width must be a number between ${MIN_VISION_DIM} and ${MAX_VISION_DIM}` };
      }
      if (v.height !== undefined && (typeof v.height !== "number" || !Number.isFinite(v.height) || v.height < MIN_VISION_DIM || v.height > MAX_VISION_DIM)) {
        return { ok: false, error: `${k}.height must be a number between ${MIN_VISION_DIM} and ${MAX_VISION_DIM}` };
      }
      if (v.format !== undefined && (typeof v.format !== "string" || !VISION_FORMATS.includes(v.format.toLowerCase()))) {
        return { ok: false, error: `${k}.format must be one of: ${VISION_FORMATS.join(", ")}` };
      }
      if (k === "stream" && v.fps !== undefined && (typeof v.fps !== "number" || !Number.isFinite(v.fps) || v.fps < MIN_STREAM_FPS || v.fps > MAX_STREAM_FPS_CEILING)) {
        return { ok: false, error: `stream.fps must be between ${MIN_STREAM_FPS} and ${MAX_STREAM_FPS_CEILING}` };
      }
      if (k === "per-wake" && v.coalesceMs !== undefined && (typeof v.coalesceMs !== "number" || !Number.isFinite(v.coalesceMs) || v.coalesceMs < 0 || v.coalesceMs > 30_000)) {
        return { ok: false, error: "per-wake.coalesceMs must be between 0 and 30000" };
      }
      const entry = {};
      if (v.width !== undefined) entry.width = evenDim(v.width);
      if (v.height !== undefined) entry.height = evenDim(v.height);
      if (v.format !== undefined) entry.format = v.format.toLowerCase();
      if (k === "stream" && v.fps !== undefined) entry.fps = Math.round(v.fps * 100) / 100;
      if (k === "per-wake" && v.coalesceMs !== undefined) entry.coalesceMs = Math.round(v.coalesceMs);
      presets[k] = entry;
    }
    out.presets = presets;
  }
  return { ok: true, value: out };
}

/**
 * Clamp `{ width, height, fps? }` against host GPU budget ceilings (applied LAST at every layer).
 * Preserves aspect ratio when scaling down to fit maxWidth × maxHeight.
 */
export function clampVisionToBudget(req, budget = DEFAULT_HOST_VISION_BUDGET, { mode = "on-demand" } = {}) {
  const b = { ...DEFAULT_HOST_VISION_BUDGET };
  if (budget && typeof budget === "object") {
    for (const [k, v] of Object.entries(budget)) {
      if (v !== undefined) b[k] = v;
    }
  }
  const isStream = mode === "stream";
  if (isStream && b.rendererCount === 0) {
    return {
      ok: false,
      reason: "stream mode is unavailable: no renderer is connected to this server",
      requested: { width: req.width, height: req.height, ...(req.fps !== undefined ? { fps: req.fps } : {}) },
      delivered: null,
      clamped: false,
      reasons: [],
    };
  }
  if (isStream && !b.gpu && !b.allowSoftwareStream) {
    return {
      ok: false,
      reason: "stream mode is disabled on software-only hosts unless the operator enables allowSoftwareStream",
      requested: { width: req.width, height: req.height, ...(req.fps !== undefined ? { fps: req.fps } : {}) },
      delivered: null,
      clamped: false,
      reasons: [],
    };
  }
  const maxW = evenDim(isStream && !b.gpu ? Math.min(b.maxWidth, b.softwareMaxWidth) : b.maxWidth);
  const maxH = evenDim(isStream && !b.gpu ? Math.min(b.maxHeight, b.softwareMaxHeight) : b.maxHeight);
  const maxFps = isStream && !b.gpu ? Math.min(b.maxStreamFps, b.softwareMaxStreamFps) : b.maxStreamFps;

  let width = req.width;
  let height = req.height;
  let fps = req.fps;
  const reasons = [];

  if (width > maxW || height > maxH) {
    const scale = Math.min(maxW / width, maxH / height);
    const oldW = width, oldH = height;
    width = evenDim(width * scale, MIN_VISION_DIM, maxW);
    height = evenDim(height * scale, MIN_VISION_DIM, maxH);
    if (oldW > maxW) reasons.push(`maxWidth=${maxW}`);
    if (oldH > maxH) reasons.push(`maxHeight=${maxH}`);
  }
  if (isStream && typeof fps === "number" && fps > maxFps) {
    fps = Math.round(maxFps * 100) / 100;
    reasons.push(`maxStreamFps=${fps}`);
  }

  return {
    ok: true,
    clamped: reasons.length > 0,
    reasons,
    requested: { width: req.width, height: req.height, ...(req.fps !== undefined ? { fps: req.fps } : {}) },
    delivered: { width, height, format: req.format, ...(fps !== undefined ? { fps } : {}), ...(req.coalesceMs !== undefined ? { coalesceMs: req.coalesceMs } : {}) },
  };
}

/**
 * Reference vision token-cost estimate (`~w*h/750` per frame, §3.2).
 * Always includes a note that actual provider tokenizers vary.
 */
export function estimateVisionTokens({ width, height, mode = "on-demand", fps = 1, wakesPerHour = 30 }) {
  const perFrame = Math.max(1, Math.ceil((width * height) / 750));
  let perHour = null;
  let basis = "per call (on-demand)";
  if (mode === "stream") {
    perHour = Math.round(perFrame * fps * 3600);
    basis = `continuous at ${fps} fps`;
  } else if (mode === "per-wake") {
    perHour = Math.round(perFrame * wakesPerHour);
    basis = `~${wakesPerHour} wakes/hour`;
  }
  return {
    tokensPerFrame: perFrame,
    tokensPerHour: perHour,
    basis,
    note: "reference estimate (~w*h/750); actual provider tokenizers vary",
  };
}

/**
 * Resolve all 3 override layers (Layer 1: Server Default → Layer 2: Persisted Agent/Keeper Settings →
 * Layer 3: Per-Call Override → Final GPU Budget Clamp) with per-field source provenance.
 */
export function resolveVisionConfig({
  serverDefaults = DEFAULT_VISION_SETTINGS,
  agentSettings = null,
  perCall = null,
  modeOverride = null,
  hostBudget = DEFAULT_HOST_VISION_BUDGET,
} = {}) {
  const modeSource = modeOverride && VISION_MODES.includes(modeOverride)
    ? "per-call"
    : (agentSettings?.mode && VISION_MODES.includes(agentSettings.mode) ? "agent" : "default");
  const mode = modeSource === "per-call"
    ? modeOverride
    : (modeSource === "agent" ? agentSettings.mode : (serverDefaults?.mode ?? "on-demand"));

  const resolvedPresets = {};
  const presetSources = {};
  const clamps = {};

  for (const m of VISION_MODES) {
    const def = serverDefaults?.presets?.[m] ?? DEFAULT_VISION_SETTINGS.presets[m];
    const ag = agentSettings?.presets?.[m] ?? {};
    const pc = m === mode && perCall ? perCall : {};
    const allowFps = m === "stream";
    const allowCoalesce = m === "per-wake";

    const mergedRaw = {
      width: pc.width ?? ag.width,
      height: pc.height ?? ag.height,
      format: pc.format ?? ag.format,
      ...(allowFps ? { fps: pc.fps ?? ag.fps } : {}),
      ...(allowCoalesce ? { coalesceMs: pc.coalesceMs ?? ag.coalesceMs } : {}),
    };
    // Keep 16:9 auto-derivation when an agent/per-call override specifies ONLY width or ONLY height
    const onlyWidth = (pc.width !== undefined && pc.height === undefined)
      || (pc.width === undefined && pc.height === undefined && ag.width !== undefined && ag.height === undefined);
    const onlyHeight = (pc.height !== undefined && pc.width === undefined)
      || (pc.width === undefined && pc.height === undefined && ag.height !== undefined && ag.width === undefined);
    const normInput = {
      ...(mergedRaw.width !== undefined ? { width: mergedRaw.width } : {}),
      ...(mergedRaw.height !== undefined ? { height: mergedRaw.height } : {}),
      ...(mergedRaw.format !== undefined ? { format: mergedRaw.format } : {}),
      ...(allowFps && mergedRaw.fps !== undefined ? { fps: mergedRaw.fps } : {}),
      ...(allowCoalesce && mergedRaw.coalesceMs !== undefined ? { coalesceMs: mergedRaw.coalesceMs } : {}),
    };
    if (onlyWidth) delete normInput.height;
    if (onlyHeight) delete normInput.width;

    const normalized = normalizeVisionPreset(normInput, def, { allowFps, allowCoalesce });
    const clamped = clampVisionToBudget(normalized, hostBudget, { mode: m });
    const delivered = clamped.ok ? clamped.delivered : normalized;
    resolvedPresets[m] = delivered;
    clamps[m] = clamped;

    const src = {
      width: pc.width !== undefined ? "per-call" : (ag.width !== undefined ? "agent" : (onlyHeight ? (pc.height !== undefined ? "per-call" : "agent") : "default")),
      height: pc.height !== undefined ? "per-call" : (ag.height !== undefined ? "agent" : (onlyWidth ? (pc.width !== undefined ? "per-call" : "agent") : "default")),
      format: pc.format !== undefined ? "per-call" : (ag.format !== undefined ? "agent" : "default"),
      ...(allowFps ? { fps: pc.fps !== undefined ? "per-call" : (ag.fps !== undefined ? "agent" : "default") } : {}),
      ...(allowCoalesce ? { coalesceMs: pc.coalesceMs !== undefined ? "per-call" : (ag.coalesceMs !== undefined ? "agent" : "default") } : {}),
    };
    if (clamped.ok && clamped.clamped) {
      if (delivered.width !== normalized.width) src.width = "budget-clamp";
      if (delivered.height !== normalized.height) src.height = "budget-clamp";
      if (allowFps && delivered.fps !== normalized.fps) src.fps = "budget-clamp";
    }
    presetSources[m] = src;
  }

  const activePreset = resolvedPresets[mode];
  const activeClamp = clamps[mode];
  return {
    mode,
    modeSource,
    presets: resolvedPresets,
    sources: { mode: modeSource, presets: presetSources },
    active: activePreset,
    clamp: activeClamp,
    tokenEstimate: estimateVisionTokens({
      width: activePreset.width,
      height: activePreset.height,
      mode,
      ...(mode === "stream" ? { fps: activePreset.fps } : {}),
    }),
  };
}

/** Human-readable delivered-size summary for tool replies & logs (§3.3). */
export function formatDeliveredSize(clamp) {
  if (!clamp?.delivered) return "";
  const d = clamp.delivered;
  const r = clamp.requested;
  const fpsD = d.fps !== undefined ? ` @ ${d.fps} fps` : "";
  const fpsR = r?.fps !== undefined ? ` @ ${r.fps} fps` : "";
  const base = `${d.width}x${d.height}${fpsD}`;
  if (!clamp.clamped) return base;
  return `${base} (requested ${r.width}x${r.height}${fpsR}, clamped by host GPU budget: ${clamp.reasons.join(", ")})`;
}
