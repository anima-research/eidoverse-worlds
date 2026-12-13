// sound-editor-test substitutes this for the seams sounds.js imports that the
// guard-label stub (main's) does not cover. Unlike sound-guard-stub, this one
// BUILDS a graph: the playhead test needs a real applyFrom → seekTo pass, so
// the audio context is a connectable fake, and the clock is a dial the test
// turns — `serverNow` here stands in for client/lib/serverclock.js's estimate.
export const editors = [];
export const registerEditor = (fn) => { editors.push(fn); };
export const registerHandler = () => {};   // the build-mode gestures (upload); this test drives the html block
export const commitEdit = () => ({ ok: true, errors: [] });
export const toast = () => {};
export const flashHint = () => {};
// the page's playback once allowed (audio/audiounlock.js): this browser allows it at once
export const playWhenAllowed = (el) => { el.play?.(); };
// the listener's volume preferences (voiceconsent.js volumeFor): a dial the test turns; sounds.js hears a change on
// the bus's 'audio:volume', as it does from the audio panel
export const prefs = { world: 1 };
export const volumeFor = (cat) => prefs[cat] ?? 1;
export const audioContextState = () => 'running';

// each node records what it is connected to (`to`), and a disconnect empties that, so a test can walk the graph
const node = (kind) => ({ kind, to: [], connect(n) { this.to.push(n); return n; }, disconnect() { this.to.length = 0; }, gain: { value: 1 } });
const param = () => ({ value: 0 });
// ONE context, as the page has one (audio/audioctx.js)
const ctx = {
  createMediaElementSource: (el) => ({ ...node('source'), el }),
  createGain: () => node('gain'),
  // the world bus's limiter (sounds.js worldGain)
  createDynamicsCompressor: () => ({ ...node('limiter'), threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() }),
  createPanner: () => ({ ...node('panner'), positionX: { value: 0 }, positionY: { value: 0 }, positionZ: { value: 0 } }),
  destination: node('destination'),
  listener: { positionX: param(), positionY: param(), positionZ: param(), forwardX: param(), forwardY: param(), forwardZ: param(), upX: param(), upY: param(), upZ: param() },
};
export const audioContext = () => ctx;
export const existingAudioContext = () => ctx;   // its state reads running: one exists

/** The dial. The test sets `clock.server` to whatever the estimated server
 *  clock should read; Date.now() stays the machine's own, deliberately
 *  skewed from it. */
export const clock = { server: 0 };
export const serverNow = () => clock.server;
