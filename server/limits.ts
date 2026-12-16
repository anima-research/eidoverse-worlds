/** An env number, VALIDATED: unset or "" is the fallback; not a number, or outside `ok`, is the fallback with a warning
 *  (NaN silently disabled a cap; Number("") is 0). Every env number in server/ reads through it. */
export function envNumber(name: string, fallback: number, ok: (n: number) => boolean = (n) => n >= 0): number {
  const raw = process.env[name]?.trim();
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (Number.isFinite(n) && ok(n)) return n;
  console.warn(`[config] ${name}=${JSON.stringify(raw)} is not valid — using ${fallback}`);
  return fallback;
}
const env = (k: string, d: number) => envNumber(k, d, (n) => Number.isInteger(n) && n >= 0);
/** A world's name at the serving doors (the sequencer, the agent door, the routes): re-exported from shared/worldname.js (the one owner). */
export { WORLD_NAME_RE } from "../shared/worldname.js";

export const LIMITS = {
  ID_LEN: env("EW_ID_LEN", 64),
  SURFACE_LEN: env("EW_SURFACE_LEN", 16),
  AUX_LEGS: env("EW_AUX_LEGS", 4),

  CAPTION_LEN: env("EW_CAPTION_LEN", 500),
  CAPTION_RATE: envNumber("EW_CAPTION_RATE", 10, (n) => n >= 1),
  CAPTION_BURST: envNumber("EW_CAPTION_BURST", 4, (n) => n >= 1),
  CAPTION_IDLE_MS: envNumber("EW_CAPTION_IDLE_MS", 15_000, (n) => n >= 50),
  CAPTION_CALL_WAIT_MS: envNumber("EW_CAPTION_CALL_WAIT_MS", 60_000, (n) => n >= 50),
  BAN_REASON_LEN: env("EW_BAN_REASON_LEN", 200),

  ANIM_TRACKS_BYTES: env("EW_ANIM_TRACKS_BYTES", 64_000),
  BODYDRAG_POSE_BYTES: env("EW_BODYDRAG_POSE_BYTES", 24_000),

  PAGE_MAX: env("EW_PAGE_MAX", 300),
  PAGE_DEFAULT: env("EW_PAGE_DEFAULT", 50),
  BC_RING: env("EW_BC_RING", 40),

  // one websocket message, whole: past it the socket closes (Bun's default is 16 MB). A 1 MiB log line (the door's cap) fits with its envelope.
  WS_MESSAGE_BYTES: env("EW_WS_MESSAGE_BYTES", 2 * 1024 * 1024),

  ATTEST_FRESH_MS: env("EW_ATTEST_FRESH_MS", 300_000),
} as const;
