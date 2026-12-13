import { bus } from '../base.js';

export const remotes = new Map();

export { noteServerTime, serverNow } from '../serverclock.js';

export async function ensureRemote(id, avatarPath, meta = {}) {
  const existing = remotes.get(id);
  if (existing) {
    if (meta.declares !== undefined) existing.declares = meta.declares;
    if (avatarPath) existing.avatarPath = avatarPath;
    bus.emit('roster');
    return existing;
  }
  const row = {
    id,
    avatarPath: avatarPath || '',
    declares: meta.declares ?? null,
    speakingUntil: 0,
    typing: false,
  };
  remotes.set(id, row);
  bus.emit('roster');
  return row;
}

/** Like remotes.js: a predecessor's late cleanup must not delete the successor that now owns the id. */
export function dropRemote(id, expected) {
  const r = remotes.get(id);
  if (!r) return null;
  if (expected && r !== expected) return null;
  remotes.delete(id);
  bus.emit('roster');
  return r;
}

/** Poses are discarded (no bodies to drive); a named no-op keeps the interface whole. */
export function pushPose() { }

export function noteSpeaking(id, ms = 4000) {
  const r = remotes.get(id);
  if (!r) return;
  r.speakingUntil = performance.now() + ms;
  bus.emit('roster');
}

/** Who is here, newest-speaker-first — what the lite player list renders. */
export const roster = () => [...remotes.values()]
  .map((r) => ({ ...r, speaking: r.speakingUntil > performance.now() }))
  .sort((a, b) => (b.speakingUntil - a.speakingUntil) || a.id.localeCompare(b.id));
