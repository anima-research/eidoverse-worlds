// Shared Happy-DOM audio test stubs: a skewed performance.now/Date.now clock and a controllable Web Audio AudioContext.
// Keep mock.module(...) bindings explicit at each test's top level so Bun resolver registration stays deterministic.

/** Install a controllable clock that advances via `advance(ms)` / `skew`.
 *  - Default (`frozenBack: 0`): live `performance.now() + skew` (optional `syncDate` also offsets `Date.now()`).
 *  - With `frozenBack > 0`: clocks start `frozenBack` ms behind real time and advance only when `skew` advances,
 *    so restoring the real clocks leaves no timestamps in the future. */
export function installSkewClock({ frozenBack = 0, syncDate = false }: { frozenBack?: number; syncDate?: boolean } = {}) {
  const realPerf = performance.now.bind(performance);
  const realDate = Date.now;
  const perfBase = frozenBack ? realPerf() - frozenBack : 0;
  const dateBase = frozenBack ? realDate() - frozenBack : 0;
  let skew = 0;
  const perfNow = () => (frozenBack ? perfBase : realPerf()) + skew;
  const dateNow = () => (frozenBack ? dateBase : realDate()) + skew;
  performance.now = perfNow;
  if (syncDate) Date.now = dateNow;
  return {
    get skew() { return skew; },
    set skew(v: number) { skew = v; },
    advance(ms: number) { skew += ms; },
    perfNow,
    dateNow,
    restore() {
      performance.now = realPerf;
      if (syncDate) Date.now = realDate;
    },
  };
}

export function mkAudioTrack(label = "audio") {
  return { kind: "audio", label, enabled: true, stopped: false, readyState: "live", stop() { this.stopped = true; } };
}

export function mkAudioStream(label = "audio", synthetic = false) {
  const t = mkAudioTrack(label);
  return { synthetic, _t: t, getTracks: () => [t], getAudioTracks: () => [t] };
}

/** Controllable AudioContext stub for micstate/micgate/voicemouths/stt unit tests.
 *  Mutate `state.room`, `state.graph`, `state.sourceThrows`, `state.analyserFails` between cases; inspect `state.reads` and `state.targets`. */
export function stubAudioContext(init: { room?: number; graph?: boolean } = {}) {
  const state = {
    room: init.room ?? 0,
    graph: init.graph ?? true,
    sourceThrows: false,
    analyserFails: false,
    reads: 0,
    targets: [] as [number, number][],
  };
  const node = () => ({ connect() {}, disconnect() {} });
  const audioContext = () => ({
    currentTime: 0,
    sampleRate: 48000,
    state: "running",
    destination: node(),
    createAnalyser: () => {
      if (state.analyserFails) throw new Error("no analyser");
      return {
        ...node(),
        fftSize: 0,
        getFloatTimeDomainData(buf?: Float32Array) {
          state.reads++;
          if (buf) buf.fill(state.room);
        },
      };
    },
    createMediaStreamSource: () => {
      if (state.sourceThrows) throw new Error("no source");
      return node();
    },
    ...(state.graph ? {
      createGain: () => ({
        ...node(),
        gain: {
          value: 0,
          setTargetAtTime(v: number, _t?: number, tau?: number) {
            this.value = v;
            if (tau !== undefined) state.targets.push([v, tau]);
          },
        },
      }),
      createMediaStreamDestination: () => ({ ...node(), stream: mkAudioStream("lane") }),
      createDelay: () => ({ ...node(), delayTime: { value: 0, setTargetAtTime() {} } }),
    } : {}),
  });
  return { state, audioContext };
}
