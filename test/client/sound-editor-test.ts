// sound-editor-test — client/lib/realize/sounds.js under the house stubs: the shared playhead runs on the SERVER clock, not the
// machine's; the editor leaves `t0` to the authority, which stamps it on its own clock; and the editor reads no guard.
//
//   bun test/client/sound-editor-test.ts
//
// The seek reads the server clock: Date.now() is skewed from it by a known amount, and a seek on Date.now() goes red.
// Play sends no `t0`: the authority stamps it (shared/sound.js CLOCK; followups.js stampMedia). test/protocol/soundclock-check.ts holds
// the playhead arithmetic.
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { withFakeClock } from '../harness/fake-clock.ts';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const here = (p: string) => join(dirname(fileURLToPath(import.meta.url)), p);
let pass = 0, fail = 0;
const check = (name: string, ok: unknown, detail = '') => {
  if (ok) { pass++; console.log(`  \x1b[32m✓\x1b[0m ${name}`); }
  else { fail++; console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ''}`); }
};
plugin({ name: 'sound-editor-stubs', setup(b) {
  for (const m of ['core', 'base', 'world'])
    stubResolve(b, new RegExp(`^(\\.\\.?/)+${m}\\.js$`), () => ({ path: here('../stubs/guard-label-stub.mjs') }));
  for (const m of ['edit/inspect', '(ui/)?ui', '(audio/)?audioctx', '(audio/)?audiounlock', '(audio/)?voiceconsent', 'serverclock'])
    stubResolve(b, new RegExp(`^(\\.\\.?/)+${m}\\.js$`), () => ({ path: here('../stubs/sound-clock-stub.mjs') }));
} });
import { GlobalRegistrator } from '@happy-dom/global-registrator';
GlobalRegistrator.register();

// A media element whose duration is known up front, so seekTo applies at once.
class FakeAudio {
  src: string; duration = 60; currentTime = 0; loop = false; paused = true; crossOrigin = ''; preload = '';
  constructor(src: string) { this.src = src; }
  play() { this.paused = false; return Promise.resolve(); }
  pause() { this.paused = true; }
  load() {}
  removeAttribute() {}
  addEventListener() {}
}
(globalThis as any).Audio = FakeAudio;

const stub: any = await import('../stubs/guard-label-stub.mjs');
const seams: any = await import('../stubs/sound-clock-stub.mjs');
// the listener's saved world volume is 0 before the first sound builds the world bus (the graph rows below read it)
seams.prefs.world = 0;
const sounds: any = await import('../../client/lib/realize/sounds.js');

// The machine's clock is 5 s AHEAD of the server's. A listener seeking on
// Date.now() lands 5 s late; on serverNow() it lands where everyone else is.
const SKEW_MS = 5_000;
const T0 = 1_760_000_000_000;                        // the author's stamp, server time
seams.clock.server = T0 + 12_000;                    // 12 s into the loop, by the server
const editor = seams.editors[0];

withFakeClock({ date: () => seams.clock.server + SKEW_MS }, () => {
  console.log('\n— the seek reads the server clock —\n');
  stub.bus.emit('comp', { id: 'radio1', type: 'sound', data: { src: 'store/audio/0123456789abcdef.mp3', playing: true, loop: true, t0: T0 } });
  const h = sounds._playing.get('radio1');
  check('a playing sound built its graph', !!h);
  check('seeks to (serverNow − t0) mod duration = 12 s, not the skewed 17 s',
    h && Math.abs(h.el.currentTime - 12) < 1e-9, h ? `currentTime=${h.el.currentTime}` : 'no handle');

  console.log('\n— the editor leaves t0 to the authority —\n');
  check('sounds.js registered its editor', typeof editor === 'function');
  stub.entities.set('radio1', { userData: {} });
  stub.entityMeta.set('radio1', { actor: 'ra', kind: 'model', ts: 1, placer: { id: 'ra', sub: 'human:discord:9001' } });
  stub.net.myId = 'ra'; stub.net.mySub = 'human:discord:9001'; stub.net.myRights = { role: 'owner' };
  const committed: any[] = [];
  const block = editor({ id: 'radio1', obj: { userData: {} }, meta: stub.entityMeta.get('radio1'), bag: {}, commit: (component: string, value: any) => committed.push({ component, value }), esc: (t: string) => t });
  check('the editor offered the form', !!block?.html && typeof block.wire === 'function');
  document.body.innerHTML = block.html;
  block.wire(document.body);
  const src = document.querySelector('[data-se="src"]') as HTMLInputElement;
  src.value = 'store/audio/0123456789abcdef.mp3';
  (document.querySelector('[data-se="play"]') as HTMLElement).click();
  const play = committed.find((c) => c.component === 'sound');
  check('play committed a playing sound', !!play && play.value?.playing === true, JSON.stringify(committed));
  check('…with no t0 of its own: neither the machine\'s clock nor its estimate of the server\'s is the playhead\'s origin',
    play && !('t0' in (play.value ?? {})), play ? `t0=${play.value?.t0} server=${seams.clock.server} machine=${Date.now()}` : '');
});

console.log('\n— the editor reads no guard —\n');
// a block that still carries a stored `guard` (one lock for everything now, decided at the door; the house's §7 Locks): the
// editor reads no placer, role or guard, so the form is offered and nothing claims anyone guards it (#260 house I399)
const radio = { userData: {} };
stub.entities.set('radio1', radio);
stub.entityMeta.set('radio1', { actor: 'ra', kind: 'model', ts: 1, placer: { id: 'bobbie', sub: 'human:discord:9002' } });
stub.comps.set('radio1', { guard: true, sound: { src: 'store/audio/0123456789abcdef.mp3', look: 'rain on the awning', playing: true, volume: 0.6, radius: 12, loop: true } });
const render = () => editor({ id: 'radio1', obj: radio, meta: stub.entityMeta.get('radio1'), bag: stub.bagOf('radio1'), commit() {}, esc: (t: string) => t })?.html ?? '';
{ const html = render();
  check('a stored guard: the form is offered', /data-se-root/.test(html), html.slice(0, 300));
  check('…and nothing says anyone guards it', !/guarded by/.test(html), html.slice(0, 300)); }
// and without the stored guard, the same
stub.comps.set('radio1', { sound: stub.bagOf('radio1').sound });
check('no stored guard: the form too', /data-se-root/.test(render()));

// R 10-28 (item 18): 32 world sounds heard at once (was 8), and the editor's radius goes to the 200 m cap
{ const S: any = await import('../../client/lib/realize/sounds.js'); const { SOUND_MAX_RADIUS } = await import('../../shared/sound.js');
  check('VOICES: 32 world sounds are heard at once', S.VOICES === 32, String(S.VOICES));
  check('the editor\'s radius field goes to SOUND_MAX_RADIUS (200 m)', new RegExp(`data-se="radius"[^>]*max="${SOUND_MAX_RADIUS}"`).test(render()) && SOUND_MAX_RADIUS === 200, render().match(/data-se="radius"[^>]*/)?.[0]); }

// #368: the sound editor refuses invalid writes via schemaRefusal (never clamping) and preserves unexposed near/pitch/spatial
{
  const runWire = (stored: any, fields: Record<string, any>, click: 'play' | 'pause') => {
    const prev = stub.comps.get('radio1');
    stub.comps.set('radio1', stored ? { sound: stored } : {});
    const committed: any[] = [];
    let msgText = '';
    const els: Record<string, any> = {
      src: { value: fields.src ?? stored?.src ?? 'store/audio/0123456789abcdef.mp3' },
      volume: { value: String(fields.volume ?? stored?.volume ?? 0.8) },
      radius: { value: String(fields.radius ?? stored?.radius ?? 12) },
      loop: { checked: fields.loop ?? (stored?.loop !== false) },
      description: { value: fields.description ?? stored?.description ?? '' },
      msg: { textContent: '', style: {} },
      play: { handlers: {} as any, addEventListener(ev: string, fn: any) { this.handlers[ev] = fn; } },
      pause: { handlers: {} as any, addEventListener(ev: string, fn: any) { this.handlers[ev] = fn; } },
      silence: { addEventListener() {} }, pick: { addEventListener() {} }, file: { addEventListener() {} },
    };
    const root = { querySelector: (sel: string) => els[/data-se="([^"]+)"/.exec(sel)?.[1] ?? ''] ?? null };
    const card = editor({ id: 'radio1', obj: radio, meta: stub.entityMeta.get('radio1'), bag: stub.bagOf('radio1'),
      commit(type: string, val: any) { committed.push({ type, val }); }, esc: (t: string) => t });
    card.wire(root);
    els[click].handlers.click?.({ target: { blur() {} } });
    msgText = els.msg.textContent;
    stub.comps.set('radio1', prev);
    return { committed, msgText };
  };
  const badRad = runWire(null, { radius: 0.5 }, 'play');
  const badDef = runWire(null, { radius: 1 }, 'play');
  const keep = runWire({ src: 'store/audio/0123456789abcdef.mp3', playing: true, loop: true, volume: 0.6, near: 0.5, radius: 1, pitch: 1.5, spatial: false }, {}, 'pause');
  check('#368 sound editor refuses out-of-range radius (0.5) and radius 1 below default near (1.5) without committing',
    badRad.committed.length === 0 && /radius/.test(badRad.msgText) && badDef.committed.length === 0 && /near \(1\.5\) is past radius \(1\)/.test(badDef.msgText),
    JSON.stringify({ badRad, badDef }));
  check('#368 sound editor preserves unexposed near/pitch/spatial on pause of a valid {near:0.5, radius:1} sound',
    keep.committed.length === 1 && keep.committed[0].val.playing === false && keep.committed[0].val.near === 0.5 && keep.committed[0].val.pitch === 1.5 && keep.committed[0].val.spatial === false,
    JSON.stringify(keep));
}

// The graph in the world: a sound comp's realization, its volume against the listener's, replace, pause, removal
// (ported from sound-probe, 12-06; the limiter's place in the graph is G1's, on these stubs. In a real browser,
// batch2-probe's SND rows hold silence at radius, a real limiter (ratio 20) and the voice cap; PRIV an untrusted link's refusal)
console.log('\n— the graph in the world —\n');
{ const STORE = 'store/audio/fedcba9876543210.wav', BOX = 'box1';
  const send = (data: any) => stub.bus.emit('comp', { id: BOX, type: 'sound', data });
  const bus = () => sounds._worldBus();
  const walk = (n: any) => { const kinds: string[] = []; for (let k = 0; n && k < 8; k++, n = n.to[0]) kinds.push(n.kind); return kinds.join(' → '); };
  const tone = { src: STORE, description: 'a probe tone', volume: 0.5, near: 8, radius: 20, playing: true, loop: true, t0: T0 };
  send(tone);
  const g = sounds._playing.get(BOX);
  check('G1 a sound comp builds one graph on the one context, and plays: its <audio> → gain → panner → the world bus → the limiter → destination',
    !!g && g.srcNode?.el === g.el && walk(g.srcNode) === 'source → gain → panner → gain → limiter → destination' && g.panner.to[0] === bus() && bus().to[0] === sounds._limiter() && g.el.paused === false,
    g ? `${walk(g.srcNode)}; paused ${g.el.paused}` : 'no graph');
  check('G2 …and every world sound feeds the same world bus', sounds._playing.get('radio1')?.panner?.to[0] === bus(), 'radio1 and box1 on different buses');
  // effectiveGain is the graph's gain × the world bus; tickSounds sets the graph's gain to volume × distance gain, which
  // inside near (8 m) is the volume: batch2-probe's SND2 drives the real tick in a browser
  g.gain.gain.value = g.sound.volume;
  check('G4 the listener\'s world volume was 0 when the bus was made (a saved preference): the authored 0.5 is heard at 0, and kept',
    bus().gain.value === 0 && sounds.effectiveGain(BOX) === 0 && g.sound.volume === 0.5, JSON.stringify({ world: bus().gain.value, eff: sounds.effectiveGain(BOX), volume: g.sound.volume }));
  seams.prefs.world = 1; stub.bus.emit('audio:volume', { cat: 'world', value: 1 });
  check('G5 the slider moving to 1 is heard live: 0.5', bus().gain.value === 1 && Math.abs(sounds.effectiveGain(BOX) - 0.5) < 1e-9, JSON.stringify({ world: bus().gain.value, eff: sounds.effectiveGain(BOX) }));
  send({ ...tone, volume: 0.9 });
  check('G6 a same-src replace adjusts in place: the same graph, volume 0.9, still playing, the listener\'s world volume untouched', sounds._playing.get(BOX) === g && g.sound.volume === 0.9 && g.srcNode.to.length === 1 && g.el.paused === false && bus().gain.value === 1,
    JSON.stringify({ same: sounds._playing.get(BOX) === g, volume: g.sound.volume, paused: g.el.paused, world: bus().gain.value }));
  seams.prefs.world = 0.5; stub.bus.emit('audio:volume', { cat: 'world', value: 0.5 });
  send({ ...tone, volume: 0.6 });   // (G8b's volume; G10 reads the listener's 0.5)
  { // the real tick (sounds.js tickSounds): the graph's gain is the authored volume × the distance gain, here 12 m off,
    // between near (8) and radius (20); the stub's vectors are given real distances for it
    const V = stub.THREE.Vector3.prototype, dt = V.distanceTo;
    V.distanceTo = function (o: any) { return Math.hypot(this.x - o.x, this.y - o.y, this.z - o.z); };
    const put = (v: any, x: number) => { v.x = x; v.y = 0; v.z = 0; return v; };
    Object.assign(stub.camera, { getWorldPosition: (v: any) => put(v, 0), getWorldDirection: (v: any) => put(v, 1) });
    const kept = new Map([...sounds._playing.keys()].map((id: string) => [id, stub.entities.get(id)]));   // the other sounds, far off for the tick
    for (const id of kept.keys()) stub.entities.set(id, { getWorldPosition: (v: any) => (id === BOX ? Object.assign(v, { x: 8, y: 4, z: 8 }) : put(v, 1000)) });   // 12 m off, on all three axes
    sounds.tickSounds();
    // written out, not gainAt's: near 8 / 12 m (inverse distance, well before radius 20's taper), so the authored near counts
    const want = 0.6 * 8 / 12, at = [g.panner.positionX.value, g.panner.positionY.value, g.panner.positionZ.value];
    check('G8b the tick sets the graph\'s gain to the authored volume × the distance gain (0.6 × 8/12 = 0.4 at 12 m), and puts its panner where the thing is',
      Math.abs(g.gain.gain.value - want) < 1e-9 && at.join() === '8,4,8', JSON.stringify({ gain: g.gain.gain.value, want, panner: at }));
    // spatial off: sound's even law (evenGainAt), full inside the taper and the same 5% fade to silence at radius 20
    send({ ...tone, volume: 0.6, spatial: false });
    sounds.tickSounds(); const even12 = sounds._playing.get(BOX)?.gain.gain.value;
    stub.entities.set(BOX, { getWorldPosition: (v: any) => put(v, 19.5) });
    sounds.tickSounds(); const even195 = sounds._playing.get(BOX)?.gain.gain.value;
    check('G8c spatial off: the tick gives full volume inside the taper (0.6 at 12 m) and fades at its edge (0.6 × 0.25 at 19.5 m of 20), not the distance law',
      Math.abs(even12 - 0.6) < 1e-9 && Math.abs(even195 - 0.15) < 1e-9, JSON.stringify({ even12, even195 }));
    send({ ...tone, volume: 0.6 });
    V.distanceTo = dt; for (const [id, r] of kept) { if (r === undefined) stub.entities.delete(id); else stub.entities.set(id, r); }
  }
  stub.bus.emit('entity', { id: BOX, kind: 'remove' });
  check('G9 the entity removed takes its graph: gone, paused, unplugged', !sounds._playing.has(BOX) && g.el.paused === true && g.srcNode.to.length === 0 && g.gain.to.length === 0 && g.panner.to.length === 0,
    JSON.stringify({ has: sounds._playing.has(BOX), paused: g.el.paused, plugged: [g.srcNode.to.length, g.gain.to.length, g.panner.to.length] }));
  send({ ...tone, volume: 0.9 });
  const g2 = sounds._playing.get(BOX);
  check('G10 …respawned and re-authored: a new graph on the same world bus, still at the listener\'s 0.5', !!g2 && g2 !== g && g2.panner.to[0] === bus() && bus().gain.value === 0.5, JSON.stringify({ rebuilt: !!g2 && g2 !== g, world: bus().gain.value }));
  send({ ...tone, playing: false });
  check('G11 playing:false pauses, the graph kept', sounds._playing.get(BOX) === g2 && g2.el.paused === true, JSON.stringify({ same: sounds._playing.get(BOX) === g2, paused: g2?.el.paused }));
  send(null);
  check('G12 data:null tears the graph down', !sounds._playing.has(BOX) && g2.srcNode.to.length === 0, JSON.stringify({ has: sounds._playing.has(BOX) }));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
