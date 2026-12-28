// test/server/server-msg-gate-test.ts — server message relay & gate unit checks consolidated from anim-backpressure,
// drag-q, and sfu-verb-gate. Sets OWN_WORLDS / WORLDS_DIR / JOIN_TOKEN BEFORE importing server/messages.ts.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/server/server-msg-gate-test.ts
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { suite } from "../gate/suite.ts";

const OWN_WORLDS = mkdtempSync(join(tmpdir(), "server-msg-gate-"));
process.env.WORLDS_DIR = OWN_WORLDS;
process.env.JOIN_TOKEN ??= "test-door";

const { MESSAGES } = await import("../../server/messages.ts");
const { World } = await import("../../server/world.ts");
const S = suite("server-msg-gate");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

try {
  // ---- 1. anim-backpressure ----
  {
    const got: Record<string, string[]> = {};
    const sock = (id: string, buffered: number) => ({ id, ws: { send: (s: string) => { (got[id] ??= []).push(JSON.parse(s).stop ? "stop" : "anim"); }, getBufferedAmount: () => buffered } });
    const me = sock("me", 0), quick = sock("quick", 0), slow = sock("slow", 10_000_000);
    const world = { clients: new Set([me, quick, slow]), sight: { frameFor: (_: unknown, m: unknown) => m }, broadcast: World.prototype.broadcast, regateReaches() {} } as any;
    const c = Object.assign(me, { world, spectator: false }) as any;
    const ctx = { c, ws: c.ws, now: Date.now(), expel: () => {} } as any;
    MESSAGES["anim"](ctx, { dur: 1, tracks: { hips: [[0, 0, 0, 1]] } });
    MESSAGES["anim"](ctx, { stop: true });
    check("a reader keeping up gets the anim and the stop", got.quick?.join() === "anim,stop", JSON.stringify(got));
    check("a socket holding a backlog skips the anim, but still gets the stop (or a loop would never end)", got.slow?.join() === "stop", JSON.stringify(got));
    check("the sender isn't echoed", !got.me, JSON.stringify(got));
  }

  // ---- 2. drag: a live drag is shown only where its release would be taken ----
  {
    const { scratchWorld } = await import("../harness/scratch-world.ts");
    const { effectiveIn } = await import("../../shared/protocol/authority.js");
    const D = scratchWorld("msg-gate"), W = D.world(), must = (r: any) => { if (!r.ok) throw new Error(JSON.stringify(r.refused)); return r; };
    const world = (id: string, component: string, value: unknown, who = "olive") => must(D.call("set", { id, component, value }, who));
    const LAMP = { kind: "spot", color: 0xffffff, intensity: 5, range: 6, shadows: true };
    D.seed({ crate: { pos: [0, 0, 0] }, lamp: { pos: [0, 0, 0], light: LAMP, text: { text: "Hello", size: 1 }, particles: { effect: "fire", scale: 1, playing: false }, "motion:a": { type: "spin", axis: "y", degPerSec: 30 } },
      vault: { pos: [5, 0, 0] }, shelf: { pos: [0, 1, 0], parent: { to: "vault", offset: [0, 1, 0] } } });
    world("vault", "lock", true); world("@world", "environment", { fogDensity: 0.01, tonemapMode: "agx" }); world("@world", "sky", { hours: 12 });
    // u-blind builds but may not inspect: you can't change what you can't read. A guest here builds; someone signed in moderates
    world("@world", "role-defs", { blind: { rank: 20, can: { build: true, inspect: false } }, tidy: { rank: 21, can: { build: true, inspect: true, editOthers: false } } });
    for (const [who, role] of [["bess", "builder"], ["cato", "moderator"], ["blin", "blind"], ["tess", "tidy"], ["vera", "basic"]]) world("@world", `roles:${who}`, { role });
    world("@world", "default-role", { role: "builder", can: { editWorld: true }, guests: "builder" });
    W.kindOf = (id: string) => (id.startsWith("anon") ? "anon" : "account");
    const out: any[] = [], heard: any[] = [], room: any = { name: "w", log: { live: W, rightsOf: (id: string) => effectiveIn(W.state(), id, { anon: W.kindOf(id) === "anon" }) }, broadcast: (m: any, _: any, o: any) => { out.push(m); heard.push(o); } };
    const send = (who: string, m: any, c: any = {}) => { const n = out.length; MESSAGES["drag"]({ c: { id: "b", actorId: who, world: room, spectator: false, ...c }, ws: { send() {} }, now: Date.now(), expel() {} } as any, { type: "drag", ...m }); return out.slice(n); };
    const lines = W.entries.length;

    // the pose of a thing dragged in the view
    const pose = { id: "crate", pos: [1, 0, 2], yaw: 0.3 };
    const m = send("bess", { ...pose, q: [0, 0, 2, 2] })[0];
    check("a usable q is relayed, normalized, with the yaw", m?.by === "b" && Math.abs(m.q[2] - Math.SQRT1_2) < 1e-15 && Math.abs(m.q[3] - Math.SQRT1_2) < 1e-15 && m.yaw === 0.3, m);
    for (const bad of [[0, 0, 0, 0], [1, 2, 3], "q", [NaN, 0, 0, 1], undefined]) { const r = send("bess", { ...pose, q: bad }); check(`a malformed q ${JSON.stringify(bad)} is not relayed (the yaw still is)`, r.length === 1 && !("q" in r[0]) && r[0].yaw === 0.3, r); }
    for (const [scale, good] of [[[2, 1, 0.5], true], [[-1, 1, 1], true], [[-2, -0.5, 3], true], [[0, 1, 1], false], [[1e-5, 1, 1], false], [[1001, 1, 1], false], [[1, 1], false]] as const) {
      const r = send("bess", { ...pose, scale }); check(`a live scale ${JSON.stringify(scale)} is ${good ? "" : "not "}shown`, good ? JSON.stringify(r[0]?.scale) === JSON.stringify(scale) : !r.length || JSON.stringify(r[0].scale) === "[1,1,1]", r); }
    const big = "x".repeat(40000), r = send("bess", { ...pose, pos: big, yaw: big });
    check("what is no position or heading is never passed on, however large", !JSON.stringify(r).includes("xxxx"), JSON.stringify(r).slice(0, 200));
    for (const [what, who, drag] of [
      ["by a visitor", "vera", pose], ["by a builder who may not inspect", "blin", pose], ["of another's thing, without editOthers", "tess", pose],
      ["of a locked thing, by someone ranked below its lock", "bess", { ...pose, id: "vault" }], ["of a thing standing on a locked one", "bess", { ...pose, id: "shelf" }],
      ["of the world itself", "olive", { ...pose, id: "@world" }], ["of a thing that isn't here", "olive", { ...pose, id: "ghost" }], ["of what every object has", "olive", { ...pose, id: "constructor" }],
    ] as const) check(`a pose dragged ${what} is not relayed`, send(who, drag).length === 0, out.at(-1));
    check("a locked thing dragged by its owner is: they are asked about the lock when they let go", send("olive", { ...pose, id: "vault" }).length === 1);
    check("a voice or other extra connection drags nothing", send("bess", pose, { surface: "voice" }).length === 0);
    const end = send("bess", { ...pose, id: "vault", end: true });
    check("the end of a drag that was never shown says only that it is over", end.length === 1 && end[0].end === true && JSON.stringify(end[0].ops) === "[]" && !("pos" in end[0]), end);
    send("bess", pose); const passing = heard.at(-1); send("bess", { ...pose, end: true });
    check("a passing sample may be skipped for a socket with a backlog; the last one never is", passing?.skipSlow === true && heard.at(-1)?.skipSlow === false, [passing, heard.at(-1)]);

    // values dragged in the inspector
    const env = { id: "@world", comp: "environment", value: { fogDensity: 0.03, tonemapMode: "agx" } }, T = { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] };
    const held = (id: string, comp: string) => W.state().entities[id].c[comp], light = held("lamp", "light"), sky = held("@world", "sky"), spin = held("lamp", "motion:a");   // a sample is the whole component as the log holds it
    const { kind: _k, shadows: _s, ...bare } = light;
    for (const [what, who, op, relayed] of [
      ["a light's brightness and colour", "bess", { id: "lamp", comp: "light", value: { ...light, intensity: 9, color: 0xff0000 } }, true],
      ["where it stands", "bess", { id: "lamp", comp: "transform", value: { ...T, pos: [1, 0, 0] } }, true],
      ["the world's environment, by its owner", "olive", env, true],
      ["the world's environment, by a builder without editWorld", "bess", env, false],
      ["the world's environment, by a guest where signed-in newcomers may", "anon-1", env, false],
      ["…and by such a newcomer", "newt", env, true],
      ["a sky of two colours", "olive", { id: "@world", comp: "sky", value: { ...sky, color: { stops: [{ at: 0, color: 255 }, { at: 1, color: 0 }] } } }, true],
      ["a sky colour with no stops", "olive", { id: "@world", comp: "sky", value: { ...sky, color: { stops: [] } } }, false],
      ["the world's sky, on a thing", "olive", { id: "lamp", comp: "sky", value: { hours: 3 } }, false],
      ["other words on a sign: shown to all, and in no log", "bess", { id: "lamp", comp: "text", value: { text: "Rude", size: 1 } }, false],
      ["a component of words it hasn't got", "bess", { id: "lamp", comp: "label", value: "Rude" }, false],
      ["a whole component it hasn't got, with nothing in it to be words", "bess", { id: "lamp", comp: "grabbable", value: {} }, false],
      ["another kind of light", "bess", { id: "lamp", comp: "light", value: { ...light, kind: "point" } }, false],
      ["a light with its kind and shadows left out", "bess", { id: "lamp", comp: "light", value: bare }, false],
      ["a stopped fire, no longer said to be stopped", "bess", { id: "lamp", comp: "particles", value: { effect: "fire", scale: 1 } }, false],
      ["a fire's size", "bess", { id: "lamp", comp: "particles", value: { effect: "fire", scale: 2, playing: false } }, true],
      ["another effect", "bess", { id: "lamp", comp: "particles", value: { effect: "smoke", scale: 1, playing: false } }, false],
      ["a brightness the registry has no room for", "bess", { id: "lamp", comp: "light", value: { ...light, intensity: -4 } }, false],
      ["a size of nothing", "bess", { id: "lamp", comp: "transform", value: { ...T, scale: [0, 1, 1] } }, false],
      ["another's motion slot (only its maker or an owner may write it)", "bess", { id: "lamp", comp: "motion:a", value: { ...spin, degPerSec: 300 } }, false],
      ["…by the world's owner", "olive", { id: "lamp", comp: "motion:a", value: { ...spin, degPerSec: 300 } }, true],
      ["a locked thing's place, by someone below its lock", "bess", { id: "vault", comp: "transform", value: { ...T, pos: [1, 0, 0] } }, false],
      ["a role", "olive", { id: "@world", comp: "roles:bess", value: { role: "builder", until: 1 } }, false],
      ["a thing that isn't here", "bess", { id: "ghost", comp: "light", value: { intensity: 1 } }, false],
    ] as const) { const got = send(who, { ops: [op] }); check(`a dragged value, ${what}: ${relayed ? "" : "not "}relayed`, relayed ? got.length === 1 && got[0].by === "b" && JSON.stringify(got[0].ops) === JSON.stringify([op]) : got.length === 0, got); }
    const bad = send("bess", { ops: [env], end: true });
    check("the last sample of a drag that may not be shown still says it is over, and shows nothing", bad.length === 1 && bad[0].end === true && bad[0].ops.length === 0, bad);
    check("a sample too large to say often is not relayed", send("bess", { ops: Array.from({ length: 200 }, () => ({ id: "lamp", comp: "transform", value: T })) }).length === 0);
    check("none of it wrote a line, or counted against anybody", W.entries.length === lines && !W.refusedAt?.size, [W.entries.length - lines, W.refusedAt?.size]);
    const t0 = performance.now(); for (let i = 0; i < 300; i++) send("bess", pose); const each = (performance.now() - t0) / 300;
    check("asking costs a sample well under a millisecond or two", each < 3, each); console.log(`  ${each.toFixed(3)} ms a sample`);
  }

  // ---- 3. sfu-verb-gate (server/server.ts spectator/surface gate) ----
  {
    const src = readFileSync(new URL("../../server/server.ts", import.meta.url), "utf8");
    const PRIMARY_ONLY = /c\.spectator \|\| \(c\.surface \?\? "world"\) !== "world"/;
    const VOICE_ELIGIBLE = /sfuPrimaryFor\(c\.world,\s*c\)/;
    check("sfuPrimaryFor admits only embodied primary or bound voice aux leg",
      /function sfuPrimaryFor\(w: World, c: Client\): Client \| null \{[\s\S]*?!c\.spectator && \(c\.surface \?\? "world"\) === "world"[\s\S]*?c\.surface === "voice" && c\.auxBound === true/.test(src));
    for (const verb of ["sfu-answer", "sfu-ice", "sfu-want-negotiate", "relay-cred", "voice-consent"]) {
      const i = src.indexOf(`case "${verb}":`);
      if (i < 0) { check(`${verb} gates on sfuPrimaryFor`, false, "case not found"); continue; }
      const end = src.indexOf("\n        }", i);
      if (end < 0) { check(`${verb} gates on sfuPrimaryFor`, false, "its body's terminator not found (a re-indent would read to the end of the file)"); continue; }
      const body = src.slice(i, end);
      check(`${verb} gates on sfuPrimaryFor`, VOICE_ELIGIBLE.test(body));
    }
    {
      const i = src.indexOf('case "sfu-pos":');
      const end = i >= 0 ? src.indexOf("\n        }", i) : -1;
      check("sfu-pos stays primary-only (aux legs inherit primary pose via SpeechGate)", i >= 0 && end > i && PRIMARY_ONLY.test(src.slice(i, end)));
    }
    const control = 'case "sfu-pos": { if (!c.world) return; }';
    check("negative control — an ungated verb is detected", !PRIMARY_ONLY.test(control) && !VOICE_ELIGIBLE.test(control));
  }
} finally {
  rmSync(OWN_WORLDS, { recursive: true, force: true });
}

S.done();
