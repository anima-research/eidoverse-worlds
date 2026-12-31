// Shim window.requestAnimationFrame onto XRSession while presenting (window.rAF is throttled in VR; skipped under IWER).
// Native clock is captured once per page; restore runs before three's own 'end' listener (registered in setSession)
// and hands any pending session callbacks back to the window clock so active rAF loops don't stall on exit.

/** Save the window's own clock exactly once per page, never per entry. */
export function captureNative(saved, win) {
  if (saved) return saved;
  return { raf: win.requestAnimationFrame.bind(win), caf: win.cancelAnimationFrame.bind(win) };
}

/** Do we shim at all? Not under an emulator whose session clock IS the window clock. */
export function shouldShim({ emulated = false } = {}) { return !emulated; }

/** The shimmed requestAnimationFrame: the session's clock while it lives, the native one once it has
 *  ended or if the session throws (a session can die between the check and the call). `pending` (optional) records
 *  each callback still waiting on the session, by its id, so the restore can hand it on; a callback handed on is
 *  dropped if the session calls it late, so it runs once. */
export function makeFrameShim({ session, native, hasEnded, pending = null }) {
  return (cb) => {
    if (hasEnded()) return native.raf(cb);
    try {
      let id;
      id = session.requestAnimationFrame((t) => {
        if (pending) { if (!pending.has(id)) return; pending.delete(id); }
        cb(t);
      });
      pending?.set(id, cb);
      return id;
    }
    catch { return native.raf(cb); }
  };
}

/** Cancel reaches both clocks: an id handed out before the swap may belong to either. */
export function makeCancelShim({ session, native, pending = null }) {
  return (id) => {
    pending?.delete(id);
    try { session.cancelAnimationFrame(id); } catch { }
    try { native.caf(id); } catch { }
  };
}

export function clockIsRestored(win, native) {
  return !!native && win.requestAnimationFrame === native.raf && win.cancelAnimationFrame === native.caf;
}

/** Capture native clock once, register 'end' restore before setSession, and shim window.rAF unless emulated.
 *  @returns {{ native, installed, restore }} */
export function installFrameClock({ win, session, saved, emulated = false, onEnd = null }) {
  const native = captureNative(saved, win);
  let ended = false, restored = false;
  const gen = (win.__xrClockGen = (win.__xrClockGen ?? 0) + 1);
  const pending = new Map();
  // An ended session never calls what is still waiting on it, so each goes to whatever clock the window now has: the
  // native one, or a newer session's shim if one owns the clock. Its old id no longer cancels it.
  const handOn = () => {
    const cbs = [...pending.values()]; pending.clear();
    for (const cb of cbs) { try { win.requestAnimationFrame(cb); } catch (e) { console.warn('[xr] a frame callback waiting at the session\'s end could not be handed to the window clock; its loop has stopped', e); } }
  };
  const restore = () => {
    ended = true;
    if (restored) return false;
    restored = true;
    if (win.__xrClockGen !== gen) { handOn(); return false; }
    win.requestAnimationFrame = native.raf; win.cancelAnimationFrame = native.caf;
    handOn();
    return true;
  };
  // registered before setSession so it fires before three's own 'end' listener (see the header)
  session.addEventListener('end', () => { restore(); if (onEnd) onEnd(); }, { once: true });
  let installed = false;
  if (shouldShim({ emulated })) {
    win.requestAnimationFrame = makeFrameShim({ session, native, hasEnded: () => ended, pending });
    win.cancelAnimationFrame = makeCancelShim({ session, native, pending });
    installed = true;
  }
  return { native, installed, restore };
}

/** @param globals where to look for an emulator (a test seam; the product never passes it) */
export function installEntryClock({ win, session, saved, globals = globalThis, onEnd = null }) {
  const emulated = !!globals?.IWER;   // IWER drives the session clock ON window.rAF; shimming feeds it to itself
  return installFrameClock({ win, session, saved, emulated, onEnd });
}
