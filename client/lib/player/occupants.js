import { bus } from '../base.js';
import { vrmaShaLoaded } from '../assets.js';
import { makeVerdictCache, seatGate, occupantScalar, nameFromAvatarPath, SEAT_CLIP_FILE } from '../../../shared/seat-core.js';

const cache = makeVerdictCache(async () => {
  const res = await fetch('/avatars', { cache: 'no-store' });
  if (!res.ok) throw new Error(`roster ${res.status}`);
  const rev = Number(res.headers.get('x-profiles-rev') ?? NaN);
  return { rev, entries: await res.json() };
});
let started = false;

export function initOccupants() {
  if (started) return;
  started = true;
  bus.on('avatar-updated', ({ name }) => cache.note(name, NaN));
  bus.on('avatar-profile-updated', ({ name, rev }) => cache.note(name, Number(rev)));
  cache.init();
}

/** The full gate for one mounted occupant, assembled from the served verdict
 *  plus this page's runtime truths. `occ` is {path, av} — the avatar path
 *  the roster knows the body by, and the live wrapper (null while loading).
 *  Returns {applied:true, contactY, scale} or {applied:false, reason} — the
 *  reason is the declared string (seat-core.js seatGate; the headless reader
 *  has only the contract half's reasons). */
export function occupyCorrectionFor(occ, sock) {
  if (!occ || !occ.path) return { applied: false, reason: 'no occupant context' };
  if (!occ.av) return { applied: false, reason: 'body loading' };
  const name = nameFromAvatarPath(occ.path);
  if (!name) return { applied: false, reason: 'no occupant context' };
  const verdict = cache.get(name);
  const bs = occ.av.bodyScale?.() ?? 1;
  const sc = occupantScalar([occ.av.root.scale.x * bs, occ.av.root.scale.y * bs, occ.av.root.scale.z * bs]);
  if (!sc.ok) return { applied: false, reason: sc.why };
  const g = seatGate({
    sock, verdict,
    pose: typeof sock?.pose === 'string' ? sock.pose : 'sitchair',
    currentSlot: occ.av.playingSlot?.() ?? occ.av.currentSlot,
    loadedClipSha256: vrmaShaLoaded(SEAT_CLIP_FILE),
    currentClipSha256: verdict?.clipSha256,
  });
  if (!g.apply) return { applied: false, reason: g.reason };
  return { applied: true, contactY: g.contactY, scale: sc.s };
}

const declared = new Map();
export function declareOccupyState(occupantId, to, slot, state, reason) {
  const key = `${to}/${slot ?? 'seat'} ${state} ${reason ?? ''}`;
  if (declared.get(occupantId) === key) return;
  declared.set(occupantId, key);
  if (state === 'approximate') console.info(`[seat] ${occupantId} on ${to}/${slot ?? 'seat'}: seat approximate — ${reason}`);
  else console.info(`[seat] ${occupantId} on ${to}/${slot ?? 'seat'}: seat ${state}`);
}
export function clearOccupyState(occupantId) { declared.delete(occupantId); }
