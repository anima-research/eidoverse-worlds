/**
 * Addressee decision slot (Weft decision slot 4 — voice-floor build step 1).
 *
 * Pure, stateless heuristic behind a swappable slot interface (`AddresseeJudge`) so a
 * small-model / Jev / Haiku backend can replace it without changing callers.
 *
 * Talk-at rule:
 * - Speaker must be within `TALK_AT_MAX_DIST_M` (4.0 m horizontally, `TALK_AT_MAX_DY_M` 2.5 m vertically).
 * - Listener must lie within the speaker's forward facing cone (`±TALK_AT_CONE_HALF_DEG` = ±45° from +Z rotated by yaw/q).
 * - Seated or lying/ragdolled speakers have no reliable horizontal talk-at facing (explicit @mentions still work).
 * - If multiple present people (humans or talk-at-enabled agents) qualify inside the cone, ONLY the one most
 *   directly in front of the speaker wins (highest cos(angle), tie-broken by shortest horizontal distance, then id);
 *   if another person is more directly in front, the agent does not wake.
 * - Speakers who declare `agent` do not implicitly wake other agents via talk-at (explicit @mentions still work),
 *   preventing two facing agents from looping indefinitely.
 * - Explicit @mentions (`to: <me>` or `@name`) ALWAYS address before non-speech filtering (so `{ to: "claude", text: "👍" }`
 *   or `"?"` reaches the agent as a mention).
 * - Acoustic self-echo (only checked on spoken/STT turns, not typed text, and never dropping replies that quote + add
 *   substantial new text) and non-speech noises NEVER implicitly address anyone.
 */
import { qNorm, qFromYaw, qRotate } from "../shared/rot.js";

/** Max horizontal distance (m) for gaze/facing talk-at without an explicit @mention. */
export const TALK_AT_MAX_DIST_M = 4.0;
/** Max vertical separation (m) for talk-at so people on another floor do not accidentally wake an agent. */
export const TALK_AT_MAX_DY_M = 2.5;
/** Half-angle (degrees) of the speaker's forward facing cone (±45° = 90° total cone). */
export const TALK_AT_CONE_HALF_DEG = 45;
export const TALK_AT_COS_MIN = Math.cos((TALK_AT_CONE_HALF_DEG * Math.PI) / 180);
/** Window (ms) in which echoed own speech text is dropped as self-echo. */
export const SELF_ECHO_WINDOW_MS = 12_000;
/** Minimum normalized length before incoming speech can be suppressed as acoustic self-echo (preserves short replies like "ok"/"thanks"). */
export const ECHO_MIN_CHARS = 12;

export interface BodyPose {
  id: string;
  pos: readonly [number, number, number];
  yaw?: number;
  q?: readonly [number, number, number, number];
  /** True for present agents (`declares === "agent"` or `self`). */
  isAgent?: boolean;
}

export interface RecentOwnSay {
  text: string;
  ts: number;
}

export interface AddresseeInput {
  speakerId: string;
  speaker: BodyPose | null;
  self: BodyPose | null;
  others: readonly BodyPose[];
  text: string;
  explicitMention?: boolean;
  /** False when the agent (or operator) turned talk-at facing wake off (explicit mentions still wake). Default true. */
  talkAtEnabled?: boolean;
  /** True when the turn arrived via voice/STT (enables acoustic self-echo suppression). False for typed text. Default true. */
  spoken?: boolean;
  recentOwnSays?: readonly RecentOwnSay[];
  now?: number;
}

export interface AddresseeDecision {
  addressed: boolean;
  by: "mention" | "talk-at" | "none";
  reason: string;
  winnerId: string | null;
  distanceM?: number;
  angleDeg?: number;
}

/** Swappable decision-slot interface (Weft slot 4). */
export type AddresseeJudge = (input: AddresseeInput) => AddresseeDecision;

const fin3 = (p: unknown): p is readonly [number, number, number] =>
  Array.isArray(p) && p.length === 3 && p.every((n) => typeof n === "number" && Number.isFinite(n));

/** Single-word non-speech vocal tics / noise markers (matched linearly per token — zero nested quantifiers, O(N)). */
const NON_SPEECH_WORDS = new Set([
  "cough", "coughs", "coughing", "sneeze", "sneezes", "sneezing",
  "sniffle", "sniffles", "sniff", "sniffs", "ahem", "hem",
  "sigh", "sighs", "yawn", "yawns", "chuckle", "chuckles",
  "laugh", "laughs", "giggle", "giggles", "gasp", "gasps", "gasping",
  "hiccup", "hiccups", "applause", "music", "noise", "inaudible",
  "silence", "blank_audio",
]);
const NON_SPEECH_PHRASES = new Set([
  "clears throat", "clear throat", "throat clear",
  "blank audio", "background noise",
  "coughs loudly", "coughs softly", "cough loudly", "cough softly",
]);

export function normalizeSpeechText(text: string): string {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Linear-time O(N) check: false for empty text, punctuation-only noise, or pure cough/non-speech markers. */
export function isAddressableSpeech(text: string): boolean {
  const norm = normalizeSpeechText(text);
  if (!norm) return false;
  if (NON_SPEECH_PHRASES.has(norm)) return false;
  const words = norm.split(" ");
  for (const w of words) {
    if (!NON_SPEECH_WORDS.has(w) && !/^(?:uh+|um+)$/.test(w)) return true;
  }
  return false;
}

/** Extra characters beyond the echoed own-say length that indicate a real reply quoting the agent, not pure acoustic bleed. */
const ECHO_EXTRA_REPLY_CHARS = 16;

/** True when incoming voice/STT text looks like an acoustic echo of what this agent just spoke within `SELF_ECHO_WINDOW_MS`.
 *  Requires >= `ECHO_MIN_CHARS` (12) so short replies ("ok", "yes", "thanks", "wait") are never suppressed, and
 *  does not drop a reply that quotes the agent and adds >= `ECHO_EXTRA_REPLY_CHARS` of new text. */
export function matchesRecentOwnSpeech(
  text: string,
  recentOwnSays: readonly RecentOwnSay[] | undefined,
  now: number,
): boolean {
  if (!recentOwnSays?.length) return false;
  const norm = normalizeSpeechText(text);
  if (norm.length < ECHO_MIN_CHARS) return false;
  for (let i = recentOwnSays.length - 1; i >= 0; i--) {
    const rec = recentOwnSays[i]!;
    if (!Number.isFinite(rec.ts) || now - rec.ts > SELF_ECHO_WINDOW_MS || now - rec.ts < -2_000) continue;
    const own = normalizeSpeechText(rec.text);
    if (own.length < ECHO_MIN_CHARS) continue;
    if (norm === own || own.includes(norm)) return true;
    if (norm.includes(own) && norm.length <= own.length + ECHO_EXTRA_REPLY_CHARS) return true;
  }
  return false;
}

/** Speaker's horizontal (+XZ) unit facing vector from `q` or `yaw` (Eidoverse avatar forward is +Z at yaw=0). */
export function speakerForwardXZ(body: BodyPose | null | undefined): [number, number] | null {
  if (!body) return null;
  const q = qNorm(body.q as number[] | undefined) ?? (Number.isFinite(body.yaw) ? qFromYaw(body.yaw!) : null);
  if (!q) return null;
  const fwd = qRotate(q, [0, 0, 1]);
  const len = Math.hypot(fwd[0], fwd[2]);
  if (!(len > 1e-4)) return null;
  return [fwd[0] / len, fwd[2] / len];
}

/** Default heuristic implementation of Weft Decision Slot 4 (`addressee`). */
export const judgeAddressee: AddresseeJudge = (input) => {
  const now = input.now ?? Date.now();
  const selfId = input.self?.id ?? "";
  if (selfId && input.speakerId && input.speakerId.toLowerCase() === selfId.toLowerCase()) {
    return { addressed: false, by: "none", reason: "self", winnerId: null };
  }
  // Explicit @mention / `to:` from another speaker ALWAYS addresses — even short reactions like "👍" or "?".
  if (input.explicitMention) {
    return { addressed: true, by: "mention", reason: "mention", winnerId: selfId || null };
  }
  if (input.talkAtEnabled === false) {
    return { addressed: false, by: "none", reason: "talk-at-disabled", winnerId: null };
  }
  if (!isAddressableSpeech(input.text)) {
    return { addressed: false, by: "none", reason: "non-speech", winnerId: null };
  }
  if (input.spoken !== false && matchesRecentOwnSpeech(input.text, input.recentOwnSays, now)) {
    return { addressed: false, by: "none", reason: "self-echo", winnerId: null };
  }

  const sp = input.speaker;
  const me = input.self;
  if (!sp || !me || !fin3(sp.pos) || !fin3(me.pos)) {
    return { addressed: false, by: "none", reason: "no-pose", winnerId: null };
  }
  // Agents do not implicitly wake each other by facing (prevents two-agent facing loops); use explicit mentions.
  if (sp.isAgent) {
    return { addressed: false, by: "none", reason: "agent-speaker", winnerId: null };
  }
  const fwd = speakerForwardXZ(sp);
  if (!fwd) {
    return { addressed: false, by: "none", reason: "no-facing", winnerId: null };
  }

  // Compete across ALL present non-stalled embodied people (humans AND eligible agents) so a person
  // directly in front of the speaker wins the cone over an agent off to the side.
  const candidates: BodyPose[] = [{ ...me, isAgent: true }];
  for (const o of input.others) {
    if (!o || !o.id) continue;
    if (o.id.toLowerCase() === selfId.toLowerCase()) continue;
    if (o.id.toLowerCase() === input.speakerId.toLowerCase()) continue;
    candidates.push(o);
  }

  let best: { id: string; cos: number; dist: number; isAgent: boolean } | null = null;
  for (const c of candidates) {
    if (!fin3(c.pos)) continue;
    const dx = c.pos[0] - sp.pos[0];
    const dy = c.pos[1] - sp.pos[1];
    const dz = c.pos[2] - sp.pos[2];
    if (Math.abs(dy) > TALK_AT_MAX_DY_M) continue;
    const dist = Math.hypot(dx, dz);
    if (!(dist > 1e-4) || dist > TALK_AT_MAX_DIST_M) continue;
    const cos = (dx * fwd[0] + dz * fwd[1]) / dist;
    if (cos < TALK_AT_COS_MIN) continue;
    if (
      !best
      || cos > best.cos + 1e-4
      || (Math.abs(cos - best.cos) <= 1e-4 && dist < best.dist - 1e-4)
      || (Math.abs(cos - best.cos) <= 1e-4 && Math.abs(dist - best.dist) <= 1e-4 && c.id < best.id)
    ) {
      best = { id: c.id, cos, dist, isAgent: !!c.isAgent };
    }
  }

  if (!best) {
    return { addressed: false, by: "none", reason: "not-in-cone-or-range", winnerId: null };
  }
  const angleDeg = Math.round((Math.acos(Math.max(-1, Math.min(1, best.cos))) * 180) / Math.PI);
  if (best.id.toLowerCase() === selfId.toLowerCase()) {
    return { addressed: true, by: "talk-at", reason: "talk-at", winnerId: best.id, distanceM: best.dist, angleDeg };
  }
  return {
    addressed: false, by: "none",
    reason: best.isAgent ? "another-agent-more-in-front" : "another-person-more-in-front",
    winnerId: best.id, distanceM: best.dist, angleDeg,
  };
};
