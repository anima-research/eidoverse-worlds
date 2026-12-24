import { releaseHook } from '../render/auto-hooks.js';

/** Retire one built emitter: unhook its per-frame update, release its GPU resources, detach its mesh. Safe to call
 *  twice. Hooks come off by identity, never by index: the array is shared with grass wind and the sky. */
export function retireEmitter(handle, autos) {
  if (!handle || handle.retired) return;
  handle.retired = true;
  const hooks = handle.hooks ?? (handle.update ? [handle.update] : []);
  for (const h of hooks) releaseHook(h, autos);
  try {
    handle.dispose?.();
  } catch { }
}

/** The world's emitter registry. `build(emitter, {id})` is the host's (THREE-bound) half: it returns, or resolves
 *  to, a handle `{mesh?, update?, hooks?, dispose()}`. `autos` is the per-frame hook array the frame loop drains.
 *  `apply(id, emitter)` is the only entry point the fold uses: the normalized emitter to attach or replace, `null`
 *  to end it. `same(a, b)`: may the emitter running as `a` become `b` by its handle's retune(b)? Absent: every change is a new one. */
export function makeEmitterRegistry({ autos, build, same, onError } = {}) {
  const live = new Map();
  let gen = 0;

  const keyOf = (emitter) => (emitter ? JSON.stringify(emitter) : null);

  async function apply(id, emitter) {
    const key = keyOf(emitter);
    const cur = live.get(id);
    if (cur && cur.key === key) return cur.handle;
    // the same one with other numbers goes on running and takes them (one still being made takes them when it is)
    if (cur && emitter && same?.(cur.emitter, emitter)) { cur.key = key; cur.emitter = emitter; cur.handle?.retune(emitter); return cur.handle; }

    const mine = ++gen;
    if (cur) {
      retireEmitter(cur.handle, autos);
      live.delete(id);
    }
    if (!emitter) return null;

    const slot = { gen: mine, key, handle: null, emitter };
    live.set(id, slot);
    let handle = null;
    try {
      handle = await build(emitter, { id });
    } catch (e) {
      if (live.get(id) === slot) live.delete(id);
      onError?.(e, id);
      return null;
    }
    if (live.get(id) !== slot) {
      retireEmitter(handle, autos);
      return null;
    }
    slot.handle = handle; if (slot.emitter !== emitter) handle.retune(slot.emitter);
    return handle;
  }

  function retire(id) {
    const cur = live.get(id);
    if (!cur) return false;
    live.delete(id);
    retireEmitter(cur.handle, autos);
    return true;
  }

  function retireAll() {
    for (const id of [...live.keys()]) retire(id);
  }

  return {
    apply,
    retire,
    retireAll,
    has: (id) => live.has(id),
    get: (id) => live.get(id)?.handle ?? null,
    emitterOf: (id) => live.get(id)?.emitter ?? null,
    get size() { return live.size; },
  };
}
