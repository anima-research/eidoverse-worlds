// ONE AudioContext for the whole page. Chrome caps a document at roughly six and a refused
// context never throws, it just never sounds. Remote voices don't play through it (only their level
// analysers live here, voice-sfu.js): voice-sfu-bridge.js sets each speaker's <audio> volume.
let ctx = null;

const onGesture = () => { if (ctx?.state === 'suspended') ctx.resume().catch(() => {}); };

/** The page's AudioContext. Created on first use, resumed opportunistically and on every user gesture. */
export function audioContext() {
  if (!ctx) {
    ctx = new (window.AudioContext ?? window.webkitAudioContext)();
    // Chrome keeps a context made before a user gesture suspended, and resume() only takes inside one
    for (const type of ['pointerdown', 'keydown', 'touchend']) globalThis.document?.addEventListener?.(type, onGesture, { capture: true, passive: true });
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

export function __resetForTest() { ctx = null; }

/** The page's context if one has been made, else null: for code that must not create one. */
export const existingAudioContext = () => ctx;

/** Has one been made yet? (Probes: do not CREATE one just to look at it.) */
export const audioContextState = () => ctx?.state ?? 'none';
