import { diffView } from '../../shared/viewdiff.js';
import { emptyView } from '../../shared/protocol/view.js';

export const state = {
  /** the view (view.js viewState): {entities, sky, terrain, grass, assets, roles, bans, recentChat, chatTotal} */
  st: emptyView(),
  /** The chat seq the join's view covered (seq × 1000), set at hydrate; -1 before. net.js keeps the live cursor. */
  lastSeq: -1,
  hydrated: false,
};

const subs = new Set();

/** Subscribe to world changes (the events above). Returns unsubscribe. */
export function onWorldChange(fn) {
  subs.add(fn);
  return () => subs.delete(fn);
}

function emit(ev) {
  for (const fn of [...subs]) {
    try { fn(ev); } catch (err) { console.error('[state] subscriber failed:', err); }
  }
}

/** Adopt a join's view wholesale (the first view of this client's fold of the door's cut). Milliseconds, sync. */
export function hydrate(view, throughSeq = -1) {
  state.st = { ...emptyView(), ...structuredClone(view ?? {}) };
  state.lastSeq = throughSeq;
  state.hydrated = true;
  emit({ type: 'hydrated' });
}

/** Adopt the next view of this client's own fold (view.js viewState) and say what changed. */
export function applyView(next, { ts } = {}) {
  const d = diffView(state.st, next);
  state.st = next;
  const depth = (id) => { let n = 0; for (let p = next.entities[id]?.parent?.to; p && n < 64; p = next.entities[p]?.parent?.to) n++; return n; };
  d.things.sort((a, b) => (b.what === 'gone') - (a.what === 'gone') || (a.what === 'born' && b.what === 'born' ? depth(a.id) - depth(b.id) : 0));
  for (const c of d.things) emit({ type: 'change', ...c });
  for (const key of d.world) emit({ type: 'world', key, ...(d.ids?.[key] ? { ids: d.ids[key] } : {}), ts: ts ?? Date.now() });
  return d;
}

/** World switch / fork / leave: back to nothing. */
export function reset() {
  state.st = emptyView();
  state.lastSeq = -1;
  state.hydrated = false;
  emit({ type: 'reset' });
}
