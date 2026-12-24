// The `particles` component's meaning + lifecycle, without a browser.
//
//   bun run test/client/particles-test.ts
//
// Three legs, matching eidoverse-worlds #25's acceptance list:
//
//   1. DECLARATION  — declared presets, bounded overrides, unknown values that
//      fail LEGIBLY, and a seed that is deterministic, persistent and shared.
//   2. LIFECYCLE    — attach → replace → remove → late join, with no duplicate
//      per-frame hooks and no leaked GPU resources, driven against a stand-in
//      with the real builder's shape (particle-fx.js buildEmitter: a handle
//      with update and dispose(); the stub counts the disposes).
//   3. PERCEPTION   — what look() says, and what a live change narrates as.

import {
  PARTICLE_PRESETS, describeParticles, emitterTransition, transitionLine, emitterSeed, mulberry32, drawnCount,
} from "../../shared/particles.js";
import { resolveParticles, instanceOf, legacyOffsetOf, ESSENTIALS } from "../../shared/particle-effects.js";
import {
  makeEmitterRegistry, retireEmitter,
} from "../../client/lib/realize/emitter-field.js";
import {
  autoHooks, ownHook, pushHostHook, releaseHook, isHostOwned, claimUnowned,
} from "../../client/lib/render/auto-hooks.js";

let passed = 0, failed = 0;
function check(name: string, ok: unknown, detail = "") {
  if (ok) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`); }
}

// ---- 1. declaration --------------------------------------------------------
// R 10-07: a value names an effect (an Essential or a stored document) and sets its params; the first protocol's flat bag
// reads as {effect: preset, at: origin, params: {count, …}}. What a viewer resolves (shared/particle-effects.js).
console.log("\ndeclaration — effects, params, bounds, legible failure\n");

const fire = resolveParticles({ effect: "fire", at: [0, 0.25, 0] }, { entityId: "hearth" });
check("an Essential resolves", fire.ok === true);
check("its amount is the Essential's own", fire.ok && fire.emitters[0].spawn.amount === PARTICLE_PRESETS.fire.count);
check("at is carried verbatim", fire.ok && JSON.stringify(fire.at) === "[0,0.25,0]");
const old = resolveParticles({ preset: "fire", origin: [0, 0.25, 0], count: 90, quality: "low" }, { entityId: "hearth" });
check("an older value reads as today's: preset → effect, origin → at, count/quality → params", old.ok && old.effect === "fire" && old.at[1] === 0.25 && old.emitters[0].spawn.amount === 90 && old.emitters[0].spawn.ratio === 0.25);
check("...exactly as its modern spelling", JSON.stringify(old) === JSON.stringify(resolveParticles({ effect: "fire", at: [0, 0.25, 0], params: { count: 90, quality: "low" } }, { entityId: "hearth" })));

const bogus = resolveParticles({ effect: "plasma" }, { entityId: "hearth" });
check("an unknown effect does not render", bogus.ok === false);
check("...and says WHY, by name, listing what would work", !bogus.ok && bogus.why.includes("plasma") && bogus.why.includes("fire"));
check("...and stays legible as an emitter anyway", describeParticles({ effect: "plasma" }).startsWith("emitting") && describeParticles({ effect: "plasma" }).includes("unknown"));
const stored = resolveParticles({ effect: "sha256:" + "a".repeat(64) }, { entityId: "h" });
check("a stored effect this viewer hasn't loaded is pending, not wrong", stored.ok === false && stored.pending === true);

const huge = resolveParticles({ preset: "fire", count: 5_000_000 }, { entityId: "hearth" });
check("an absurd count (an older value) is clamped, not honoured", huge.ok && huge.emitters[0].spawn.amount === 600);
check("...and the clamp is reported", huge.ok && huge.notes.some((n: string) => n.includes("count clamped")));
const far = resolveParticles({ effect: "fire", at: [0, 0, 400] }, { entityId: "hearth" });
check("at stays entity-relative (bounded)", far.ok && far.at[2] === 8);
check("...and says so", far.ok && far.notes.some((n: string) => n.includes("its own thing")));
const junk = resolveParticles({ effect: "fire", params: { wobble: 3 } }, { entityId: "hearth" });
check("params the effect doesn't declare are named, not dropped in silence", junk.ok && junk.notes.some((n: string) => n.includes("wobble")));
const badTex = resolveParticles({ effect: "fire", params: { texture: "../../etc/passwd" } }, { entityId: "hearth" });
check("a texture outside the particle library is refused", badTex.ok && badTex.emitters[0].render.texture === null);
const goodTex = resolveParticles({ effect: "fire", params: { texture: "eidoverse/assets/particle_textures/flame_05.png" } }, { entityId: "hearth" });
check("a texture inside it is kept", goodTex.ok && goodTex.emitters[0].render.texture.endsWith("flame_05.png"));
check("a non-object value fails legibly", resolveParticles(42 as unknown as object).ok === false);
check("at nonsense degrades to the entity's own origin", (() => { const r = resolveParticles({ effect: "fire", at: "here" }, { entityId: "h" }); return r.ok && JSON.stringify(r.at) === "[0,0,0]"; })());

// determinism / persistence / sharedness of the seed
check("an authored seed is the seed", emitterSeed("hearth", { effect: "fire", seed: 1234 }) === 1234);
check("an unauthored seed is derived, not rolled", emitterSeed("hearth", { effect: "fire" }) === emitterSeed("hearth", { effect: "fire" }));
check("...and is per-entity (two hearths are not the same fire)", emitterSeed("hearth", { effect: "fire" }) !== emitterSeed("brazier", { effect: "fire" }));
check("...and an older value's seed is the modern one's", emitterSeed("hearth", { preset: "fire" }) === emitterSeed("hearth", { effect: "fire" }));
check("...and survives a re-author of the same value (replay-stable)", resolveParticles({ effect: "fire" }, { entityId: "hearth" }).seed === resolveParticles({ effect: "fire" }, { entityId: "hearth" }).seed);
check("the seeded stream is in range", Array.from({ length: 200 }, mulberry32(7)).every((v) => v >= 0 && v < 1));

// quality reduces DRAWN particles only, and the two tiers compose as a minimum
check("a low tier draws fewer", drawnCount(200, 1, "low") === 50);
check("an unknown tier draws everything", drawnCount(200, 1, "ludicrous") === 200);
check("an authored low (ratio 0.25) + client high stays low (an author's cap is not local)", drawnCount(200, 0.25, "high") === 50);
check("authored med + client med does not compound", drawnCount(200, 0.5, "med") === 100);
check("every Essential reads as the preset it was", Object.keys(ESSENTIALS).every((k) => PARTICLE_PRESETS[k].reads === ESSENTIALS[k].reads) && Object.keys(ESSENTIALS).length === 9);
check("instanceOf keeps every live key an older value said (retired origin read via legacyOffsetOf)", JSON.stringify(instanceOf({ preset: "stars", seed: 5, origin: [1, 2, 3], count: 80, lifetime: 2.5 })) === JSON.stringify({ effect: "stars", seed: 5, params: { count: 80, lifetime: 2.5 } }) && JSON.stringify(legacyOffsetOf({ preset: "stars", origin: [1, 2, 3] })) === "[1,2,3]");

// ---- 2. lifecycle ----------------------------------------------------------
console.log("\nlifecycle — attach, replace, remove, late join, no hook growth\n");

// Stand-in for the host's build (emitters.js build, over particle-fx.js buildEmitter): a handle with update and dispose(),
// the stub's dispose counting so the registry's retire can be seen. Like the real build it pushes its own update into the
// hook array (the registry never pushes, only releases). A browserless run can't load the real one (THREE, core.js's scene).
type Sys = { update: () => void; disposed: number; count: number; seed?: number; inScene: boolean; took?: any };
function makeUpstreamStub(autos: (() => void)[]) {
  const built: Sys[] = [];
  return {
    built,
    build(emitter: { count: number; seed?: number }) {
      const sys: Sys = { update: () => {}, disposed: 0, count: emitter.count, seed: emitter.seed, inScene: true };
      autos.push(sys.update);                     // as emitters.js's build does
      built.push(sys);
      return {
        update: sys.update,
        dispose() { sys.disposed++; sys.inScene = false; },
        retune(e: any) { sys.took = e; },
        sys,
      };
    },
  };
}

{
  const autos: (() => void)[] = [() => {}];       // the sky already has one
  const up = makeUpstreamStub(autos);
  const reg = makeEmitterRegistry({ autos, build: (e: any) => up.build(e), same: (a: any, b: any) => a.effect === b.effect });
  const base = autos.length;

  const fireE = resolveParticles({ effect: "fire" }, { entityId: "hearth" });
  await reg.apply("hearth", fireE);
  check("attach registers exactly one hook", autos.length === base + 1);
  check("attach builds exactly one system", up.built.length === 1);

  await reg.apply("hearth", fireE);
  check("re-authoring the identical bag rebuilds nothing", up.built.length === 1);
  check("...and does not grow hooks", autos.length === base + 1);

  const smokeE = resolveParticles({ effect: "smoke" }, { entityId: "hearth" });
  await reg.apply("hearth", smokeE);
  check("replace builds the new emitter", up.built.length === 2);
  check("replace RETIRES the old one", up.built[0].disposed === 1);
  check("replace leaves one hook, not two", autos.length === base + 1);
  check("...and only the survivor is in the scene", up.built[0].inScene === false && up.built[1].inScene === true);

  // a drag of its size, and a stop: the running one takes them (`same`), and the slot's key follows (house I159, #260), or
  // replaying the bag it now matches (a snapshot repeating the stop) rebuilds the fire
  const stoppedE = { ...resolveParticles({ effect: "smoke", params: { size: 2 } }, { entityId: "hearth" }), playing: false };
  await reg.apply("hearth", stoppedE); const took = up.built[1].took; up.built[1].took = null;
  await reg.apply("hearth", { ...stoppedE });
  check("other numbers and a stop are taken by the one running, and the same bag again is nothing", up.built.length === 2 && took === stoppedE && up.built[1].took === null, `built ${up.built.length}`);

  reg.retire("hearth");
  check("remove disposes", up.built[1].disposed === 1);
  check("remove unhooks — the array is back where it started", autos.length === base);
  check("remove is idempotent", reg.retire("hearth") === false && autos.length === base);
  check("the registry is empty", reg.size === 0);

  // late join: the whole log replays, every entry through the same path
  await reg.apply("hearth", fireE);
  check("a late joiner folding the same log gets one emitter", reg.size === 1 && up.built.length === 3);
  check("...with the same seed the live clients have", up.built.length === 3 && up.built[2].seed === up.built[0].seed
    && up.built[2].seed === emitterSeed("hearth", { preset: "fire" }), `late ${up.built[2]?.seed} live ${up.built[0]?.seed}`);
  check("...and one hook", autos.length === base + 1);

  // ten replaces in a row
  for (let i = 0; i < 10; i++) {
    await reg.apply("hearth", resolveParticles({ effect: i % 2 ? "fire" : "smoke" }, { entityId: "hearth" }));
  }
  check("ten replaces leave ONE hook", autos.length === base + 1);
  check("...and one live system", up.built.filter((s) => s.disposed === 0).length === 1);
  reg.retireAll();
  check("retireAll returns the hook array to the sky's own", autos.length === base);
}

{
  // A build that finishes after its entity was already replaced or removed.
  const autos: (() => void)[] = [];
  const up = makeUpstreamStub(autos);
  let release: (() => void) | null = null;
  const slow = new Promise<void>((r) => { release = r; });
  const reg = makeEmitterRegistry({
    autos,
    build: async (e: any) => { await slow; return up.build(e); },
  });
  const p = reg.apply("hearth", resolveParticles({ effect: "fire" }, { entityId: "hearth" }));
  reg.retire("hearth");                            // removed while the texture downloads
  release!();
  await p;
  check("a build that lands after removal retires itself", up.built[0]?.disposed === 1);
  check("...and leaves no hook behind", autos.length === 0);
  check("...and no registry entry", reg.size === 0);

  // someone arrives while a number is being dragged: each step comes sooner than the build, and must not start it over
  const held = Promise.withResolvers<void>(), up2 = makeUpstreamStub([]);
  const reg2 = makeEmitterRegistry({ autos: [], same: (a: any, b: any) => a.effect === b.effect, build: async (e: any) => { await held.promise; return up2.build(e); } });
  const step = (size: number) => resolveParticles({ effect: "fire", params: { size } }, { entityId: "hearth" });
  const all = [0.5, 0.6, 0.7].map((s) => reg2.apply("hearth", step(s))); held.resolve(); await Promise.all(all);
  check("numbers that change while it is being made start no second one: it takes the newest when it stands", up2.built.length === 1 && up2.built[0].disposed === 0 && (up2.built[0].took as any)?.emitters[0].size.base === 0.7, JSON.stringify(up2.built.map((b) => [b.disposed, !!b.took])));
}

{
  // A failing build must not strand a slot or a hook.
  const autos: (() => void)[] = [];
  const reg = makeEmitterRegistry({ autos, build: () => { throw new Error("no scene"); }, onError: () => {} });
  await reg.apply("hearth", resolveParticles({ effect: "fire" }, { entityId: "hearth" }));
  check("a failed build leaves nothing behind", reg.size === 0 && autos.length === 0);
}

{
  // Hooks come off by identity — an emitter must never unhook the sky's.
  const skyHook = () => {};
  const autos: (() => void)[] = [skyHook];
  const handle = { update: () => {}, dispose() {} };
  autos.unshift(handle.update);                    // registered BEFORE the sky's
  retireEmitter(handle as any, autos);
  check("retirement removes its own hook by identity", autos.length === 1 && autos[0] === skyHook);
  retireEmitter(handle as any, autos);
  check("retiring twice is a no-op", autos.length === 1 && autos[0] === skyHook);
}

// ---- 2c. hook OWNERSHIP across an async build ------------------------------
console.log("\nhook ownership — a subsystem that claims by diff must not adopt someone else's\n");

{
  // The interleaving Mica named: the sky snapshots, THEN an emitter registers
  // while the build is still awaiting, THEN the sky's own hook lands. An
  // identity diff alone calls both of them the sky's.
  const autos = autoHooks();
  autos.length = 0;
  const skyHookOld = () => {};
  autos.push(skyHookOld);                                   // a previous sky's hook

  const before = new Set(autos);                            // snapshotSceneOwnership()
  const emitterHook = pushHostHook(() => {});               // …registers DURING the build
  const skyHook = () => {}; autos.push(skyHook);            // …and the build finishes

  const claimed = claimUnowned(before, autos);
  check("the sky claims its own new hook", claimed.includes(skyHook));
  check("...and NOT the emitter's, which arrived during the build", !claimed.includes(emitterHook));
  check("...and not the one it already had", !claimed.includes(skyHookOld));

  for (const h of claimed) releaseHook(h, autos);            // teardownSky()
  check("teardown removes only the sky's hook",
    autos.length === 2 && autos.includes(skyHookOld) && autos.includes(emitterHook));
  check("...and still marked as its own", isHostOwned(emitterHook));

  releaseHook(emitterHook, autos);
  check("releasing drops the mark too", !isHostOwned(emitterHook) && !autos.includes(emitterHook));
  check("releasing twice is a no-op", releaseHook(emitterHook, autos) === false);

  // ownHook marks a hook an upstream library registered on our behalf
  const upstreamRegistered = () => {}; autos.push(upstreamRegistered);
  ownHook(upstreamRegistered);
  check("a hook upstream pushed for us can still be claimed as ours",
    !claimUnowned(new Set([skyHookOld]), autos).includes(upstreamRegistered));
  autos.length = 0;
}

// ---- 3. perception ---------------------------------------------------------
console.log("\nperception — what look() names, and what a change narrates as\n");

const desc = describeParticles({ effect: "fire", at: [0, 0.25, 0] });
check("an older value reads the same", describeParticles({ preset: "fire", origin: [0, 0.25, 0] }) === desc);
check("look() names the semantic emitter", desc.startsWith("emitting fire"));
check("...says where on the entity it is, in local coordinates", desc.includes("local origin [0, 0.25, 0]"));
check("...says it is active", desc.includes("active"));
check("...does NOT enumerate sprites", !/\d{2,}\s*(sprites|particles\b\s*\d)/.test(desc) && !desc.includes("count"));
check("...and claims no heat, light, sound or contact",
  !/(warm|heat|hot|light|glow|sound|crackl|touch)/i.test(desc));
check("a bare `components: particles` is not what anyone sees", !desc.includes("components:"));

check("begin/change/end are distinguished",
  emitterTransition(null, { preset: "fire" })!.kind === "begin"
  && emitterTransition({ preset: "fire" }, { preset: "smoke" })!.kind === "change"
  && emitterTransition({ preset: "fire" }, null)!.kind === "end");
check("an identical re-author is not a change", emitterTransition({ preset: "fire" }, { preset: "fire" }) === null);
check("nothing to nothing is nothing", emitterTransition(null, null) === null);

const beginLine = transitionLine("antra", "hearth", emitterTransition(null, { preset: "fire" }));
check("the live line carries actor, entity and preset",
  beginLine!.includes("antra") && beginLine!.includes("[hearth]") && beginLine!.includes("fire"));
const changeLine = transitionLine("antra", "hearth", emitterTransition({ preset: "fire" }, { preset: "smoke" }));
check("a preset swap narrates as a change with both states",
  changeLine!.includes("fire") && changeLine!.includes("smoke"));
const tuneLine = transitionLine("antra", "hearth",
  emitterTransition({ preset: "fire", size: 0.5 }, { preset: "fire", size: 0.6 }));
check("a same-preset retune narrates as a retune", tuneLine!.includes("retunes"));
const endLine = transitionLine("antra", "hearth", emitterTransition({ preset: "fire" }, null));
check("an end narrates as an end", endLine!.includes("puts out"));
check("no line for a non-change", transitionLine("antra", "hearth", null) === null);
const stop = emitterTransition({ effect: "fire" }, { effect: "fire", playing: false });
check("playing off narrates as a stop, and back on as a start", stop?.kind === "stop" && transitionLine("antra", "hearth", stop)!.includes("stops the fire")
  && emitterTransition({ effect: "fire", playing: false }, { effect: "fire" })?.kind === "start");
check("a stopped emitter reads as one that can emit, stopped", describeParticles({ effect: "smoke", playing: false }).startsWith("can emit smoke") && describeParticles({ effect: "smoke", playing: false }).includes("stopped"));

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
