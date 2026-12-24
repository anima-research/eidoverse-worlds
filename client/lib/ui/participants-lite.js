import { bus } from '../base.js';
import { applyPresenceWire, applyStalledWire } from '../../../shared/presence-wire.js';

export const remotes = new Map();

export { noteServerTime, serverNow } from '../server-clock.js';

export async function ensureRemote(id, avatarPath, meta = {}) {
  const existing = remotes.get(id);
  if (existing) {
    if (meta.authority) {
      existing.stalled = false;
      delete existing.presence;
    }
    if (meta.declares !== undefined) existing.declares = meta.declares;
    if (meta.stalled !== undefined) applyStalledWire(existing, !!meta.stalled);
    if (meta.presence !== undefined) applyPresenceWire(existing, meta);
    if (avatarPath) existing.avatarPath = avatarPath;
    bus.emit('roster');
    return existing;
  }
  const row = {
    id,
    avatarPath: avatarPath || '',
    declares: meta.declares ?? null,
    stalled: !!meta.stalled,
    speakingUntil: 0,
    typing: false,
  };
  if (meta.presence !== undefined) applyPresenceWire(row, meta);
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

/** Lite has no 3D bodies to drive; keep only remote presence up to date for People Here. */
export function pushPose(id, pose) {
  const r = remotes.get(id);
  if (r && applyPresenceWire(r, pose)) bus.emit('roster');
}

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
