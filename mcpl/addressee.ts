/**
 * Talk-at addressee judge (`mcpl/addressee.ts`).
 *
 * Talk-at rule:
 * - Explicit mentions (`to: <me>`, `@name` or the bare name) ALWAYS address before non-speech filtering (so `{ to: "claude", text: "👍" }`
 *   or `"?"` reaches the agent as a mention).
 * - Non-speech (text containing no letter or digit) and acoustic self-echo (only checked on `spoken: true` turns,
 *   never typed text, and never dropping replies that quote + add substantial new text) never wake via talk-at.
 * - Speaker must be within `TALK_AT_MAX_DIST_M` (4.0 m horizontally, `TALK_AT_MAX_DY_M` 2.5 m vertically),
 *   and the listener must lie within ±45° of the speaker's forward facing (`q` or `yaw`; agent-senses.ts lookYaw
 *   says which way: a headset's head, a seated head on its seat, else the body; nobody lying down has one). Looking at someone is how you talk to them, whoever you are: an AI's words wake an AI too.
 * - All present non-stalled people (humans and talk-at-enabled agents) compete for the cone; ONLY the one most
 *   directly in front of the speaker wins (highest cos(angle), tie-broken by distance, then id).
 */
import { qNorm, qFromYaw, qRotate } from "../shared/rot.js";

export const TALK_AT_MAX_DIST_M = 4.0;
export const TALK_AT_MAX_DY_M = 2.5;
export const TALK_AT_CONE_HALF_DEG = 45;
const TALK_AT_COS_MIN = Math.cos((TALK_AT_CONE_HALF_DEG * Math.PI) / 180);
export const SELF_ECHO_WINDOW_MS = 12_000;
const ECHO_MIN_CHARS = 12;
const ECHO_EXTRA_REPLY_CHARS = 16;

export interface BodyPose {
  id: string;
  pos: readonly [number, number, number];
  yaw?: number;
  q?: readonly [number, number, number, number];
  seated?: boolean;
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
  talkAtEnabled?: boolean;
  wakeOnSay?: boolean;
  spoken?: boolean;
  recentOwnSays?: readonly RecentOwnSay[];
  now?: number;
}

export interface AddresseeDecision {
  addressed: boolean;
  by: "mention" | "talk-at" | "wake-on-say" | "none";
}

const fin3 = (p: unknown): p is readonly [number, number, number] =>
  Array.isArray(p) && p.length === 3 && p.every((n) => typeof n === "number" && Number.isFinite(n));

export function normalizeSpeechText(text: string): string {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when text contains at least one letter or digit (punctuation/emoji-only lines never talk-at wake). */
export function isAddressableSpeech(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(String(text ?? ""));
}

/** True when incoming spoken/STT text looks like an acoustic echo of what this agent just spoke within
 *  `SELF_ECHO_WINDOW_MS` (protects speaker-in-room agents from 40–50 false wakes/min). Preserves short replies
 *  (< 12 chars) and replies that quote the agent + add >= 16 chars of new text. */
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

function speakerForwardXZ(body: BodyPose): [number, number] | null {
  const q = qNorm(body.q as number[] | undefined) ?? (Number.isFinite(body.yaw) ? qFromYaw(body.yaw!) : null);
  if (!q) return null;
  const fwd = qRotate(q, [0, 0, 1]);
  const len = Math.hypot(fwd[0], fwd[2]);
  return len > 1e-4 ? [fwd[0] / len, fwd[2] / len] : null;
}

export function judgeAddressee(input: AddresseeInput): AddresseeDecision {
  const selfId = input.self?.id ?? "";
  if (input.explicitMention) return { addressed: true, by: "mention" };
  if (!isAddressableSpeech(input.text)) return { addressed: false, by: "none" };
  if (input.spoken !== false && matchesRecentOwnSpeech(input.text, input.recentOwnSays, input.now ?? Date.now())) {
    return { addressed: false, by: "none" };
  }
  const fallback: AddresseeDecision = input.wakeOnSay
    ? { addressed: true, by: "wake-on-say" }
    : { addressed: false, by: "none" };
  if (input.talkAtEnabled === false) return fallback;

  const sp = input.speaker;
  const me = input.self;
  if (!sp || !me || !fin3(sp.pos) || !fin3(me.pos)) return fallback;
  const fwd = speakerForwardXZ(sp);
  if (!fwd) return fallback;

  let bestId = "";
  let bestCos = -Infinity;
  let bestDist = Infinity;
  const consider = (c: BodyPose) => {
    if (!c?.id || !fin3(c.pos)) return;
    if (Math.abs(c.pos[1] - sp.pos[1]) > TALK_AT_MAX_DY_M) return;
    const dx = c.pos[0] - sp.pos[0], dz = c.pos[2] - sp.pos[2];
    const dist = Math.hypot(dx, dz);
    if (!(dist > 1e-4) || dist > TALK_AT_MAX_DIST_M) return;
    const cos = (dx * fwd[0] + dz * fwd[1]) / dist;
    if (cos < TALK_AT_COS_MIN) return;
    if (
      !bestId
      || cos > bestCos + 1e-4
      || (Math.abs(cos - bestCos) <= 1e-4 && dist < bestDist - 1e-4)
      || (Math.abs(cos - bestCos) <= 1e-4 && Math.abs(dist - bestDist) <= 1e-4 && c.id < bestId)
    ) {
      bestId = c.id; bestCos = cos; bestDist = dist;
    }
  };
  consider(me);
  for (const o of input.others) {
    if (!o?.id) continue;
    if (o.id.toLowerCase() === selfId.toLowerCase() || o.id.toLowerCase() === input.speakerId.toLowerCase()) continue;
    consider(o);
  }
  return bestId && bestId.toLowerCase() === selfId.toLowerCase()
    ? { addressed: true, by: "talk-at" }
    : fallback;
}
