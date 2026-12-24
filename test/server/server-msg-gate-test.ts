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
const S = suite("server-msg-gate");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

try {
  // ---- 1. anim-backpressure ----
  {
    const got: Record<string, string[]> = {};
    const sock = (id: string, buffered: number) => ({ id, ws: { send: (s: string) => { (got[id] ??= []).push(JSON.parse(s).stop ? "stop" : "anim"); }, getBufferedAmount: () => buffered } });
    const me = sock("me", 0), quick = sock("quick", 0), slow = sock("slow", 10_000_000);
    const world = { clients: new Set([me, quick, slow]), broadcast(m: unknown, except: any) { for (const t of this.clients) if (t !== except) t.ws.send(JSON.stringify(m)); } } as any;
    const c = Object.assign(me, { world, spectator: false }) as any;
    const ctx = { c, ws: c.ws, now: Date.now(), expel: () => {} } as any;
    MESSAGES["anim"](ctx, { dur: 1, tracks: { hips: [[0, 0, 0, 1]] } });
    MESSAGES["anim"](ctx, { stop: true });
    check("a reader keeping up gets the anim and the stop", got.quick?.join() === "anim,stop", JSON.stringify(got));
    check("a socket holding a backlog skips the anim, but still gets the stop (or a loop would never end)", got.slow?.join() === "stop", JSON.stringify(got));
    check("the sender isn't echoed", !got.me, JSON.stringify(got));
  }

  // ---- 2. drag-q ----
  {
    const out: any[] = [];
    // u-blind builds but may not inspect (a stored inspect: false): you can't change what you can't read
    const roles: Record<string, string> = { "u-builder": "builder", "u-visitor": "basic", "u-blind": "blind" };
    const world: any = { name: "w", log: { rightsOf: (id: string) => ({ can: { build: (roles[id] ?? "basic") !== "basic", inspect: roles[id] === "builder" } }) }, broadcast: (m: any) => out.push(m) };
    const ctx: any = { c: { id: "b", actorId: "u-builder", world, spectator: false }, ws: { send() {} }, now: Date.now(), expel() {} };
    let n = out.length;
    MESSAGES["drag"](ctx, { type: "drag", id: "crate", pos: [1, 0, 2], yaw: 0.3, q: [0, 0, 2, 2] });
    const m = out.at(-1);
    check("a usable q is relayed, normalized, with the yaw", out.length === n + 1 && !!m && Array.isArray(m.q) && Math.abs(m.q[2] - Math.SQRT1_2) < 1e-15 && Math.abs(m.q[3] - Math.SQRT1_2) < 1e-15 && m.yaw === 0.3, JSON.stringify(m));
    for (const bad of [[0, 0, 0, 0], [1, 2, 3], "q", [NaN, 0, 0, 1]]) {
      n = out.length;
      MESSAGES["drag"](ctx, { type: "drag", id: "crate", pos: [1, 0, 2], yaw: 0.3, q: bad });
      check(`a malformed q ${JSON.stringify(bad)} is not relayed (the yaw still is)`, out.length === n + 1 && !("q" in out.at(-1)) && out.at(-1).yaw === 0.3, JSON.stringify(out.at(-1)));
    }
    n = out.length;
    MESSAGES["drag"](ctx, { type: "drag", id: "crate", pos: [1, 0, 2], yaw: 0.3 });
    check("a yaw-only drag (an old client) relays exactly as before", out.length === n + 1 && !("q" in out.at(-1)), JSON.stringify(out.at(-1)));
    for (const [sc, relayed] of [[[2, 1, 0.5], true], [[-1, 1, 1], true], [[-2, -0.5, 3], true], [[0, 1, 1], false], [[1e-5, 1, 1], false], [[1001, 1, 1], false], [[1, 1], false]] as const) {
      n = out.length;
      MESSAGES["drag"](ctx, { type: "drag", id: "crate", pos: [1, 0, 2], yaw: 0.3, scale: sc });
      check(`a live scale ${JSON.stringify(sc)} is ${relayed ? "" : "not "}relayed`, out.length === n + 1 && (relayed ? JSON.stringify(out.at(-1).scale) === JSON.stringify(sc) : !("scale" in out.at(-1))), JSON.stringify(out.at(-1)));
    }
    n = out.length;
    for (const who of ["u-visitor", "u-blind"]) MESSAGES["drag"]({ ...ctx, c: { id: "v", actorId: who, world, spectator: false } }, { type: "drag", id: "crate", pos: [9, 0, 9], yaw: 0, q: [0, 0, 0, 1] });
    check("a basic-role participant's drag is not relayed (the door's role, by identity), nor a builder's who may not inspect", out.length === n, JSON.stringify(out.slice(n)));
  }

  // ---- 2b. values being dragged ----
  {
    const out: any[] = [];
    const script = { src: `sha256:${"a".repeat(64)}`, scope: { ids: "self", comps: ["light"] }, on: ["timer"], every: 9000 };
    const lamp = { transform: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }, light: { kind: "point", color: 0xffffff, intensity: 5, range: 6, daytime: "dim" }, text: { text: "Hello", size: 1 }, particles: { effect: "fire", scale: 1 }, "script:tick": script };
    const st: any = { entities: { "@world": { born: 0, c: { "roles:u-owner": { role: "owner" }, "roles:u-builder": { role: "builder" }, environment: { fogDensity: 0.01, tonemapMode: "agx" } } }, lamp: { born: 1, c: lamp } } };
    const world: any = { name: "w", log: { live: { state: () => st, entries: [] }, rightsOf: () => ({ can: { build: true, inspect: true } }) }, broadcast: (m: any) => out.push(m) };
    const send = (who: string, ops: any[], end = false) => { const n = out.length; MESSAGES["drag"]({ c: { id: "b", actorId: who, world, spectator: false }, ws: { send() {} }, now: Date.now(), expel() {} } as any, { type: "drag", ops, ...(end ? { end: true } : {}) }); return out.slice(n); };
    const env = { id: "@world", comp: "environment", value: { fogDensity: 0.03, tonemapMode: "agx" } };
    for (const [what, who, op, relayed] of [
      ["a light's brightness and colour", "u-builder", { id: "lamp", comp: "light", value: { ...lamp.light, intensity: 9, color: 0xff0000 } }, true],
      ["where it stands", "u-builder", { id: "lamp", comp: "transform", value: { ...lamp.transform, pos: [1, 0, 0] } }, true],
      ["the world's environment, by its owner", "u-owner", env, true],
      ["the world's environment, by a builder without editWorld", "u-builder", env, false],
      ["other words on a sign: shown to all, and in no log", "u-builder", { id: "lamp", comp: "text", value: { text: "Rude", size: 1 } }, false],
      ["a component of words it hasn't got", "u-builder", { id: "lamp", comp: "label", value: "Rude" }, false],
      ["another kind of light", "u-builder", { id: "lamp", comp: "light", value: { ...lamp.light, kind: "spot" } }, false],
      ["a brightness the registry has no room for", "u-builder", { id: "lamp", comp: "light", value: { ...lamp.light, intensity: -4 } }, false],
      ["a size of nothing", "u-builder", { id: "lamp", comp: "transform", value: { ...lamp.transform, scale: [0, 1, 1] } }, false],
      ["a fire's size", "u-builder", { id: "lamp", comp: "particles", value: { effect: "fire", scale: 2 } }, true],
      ["another effect", "u-builder", { id: "lamp", comp: "particles", value: { effect: "smoke", scale: 1 } }, false],
      ["how often its script runs", "u-builder", { id: "lamp", comp: "script:tick", value: { ...script, every: 5000 } }, false],
      ["a role", "u-owner", { id: "@world", comp: "roles:u-builder", value: { role: "builder", until: 1 } }, false],
      ["a thing that isn't here", "u-builder", { id: "ghost", comp: "light", value: { intensity: 1 } }, false],
    ] as const) { const got = send(who, [op]); check(`a dragged value, ${what}: ${relayed ? "" : "not "}relayed`, relayed ? got.length === 1 && got[0].by === "b" && JSON.stringify(got[0].ops) === JSON.stringify([op]) : got.length === 0, JSON.stringify(got)); }
    const bad = send("u-builder", [env], true);
    check("the last sample of a drag that may not be shown still says it is over, and shows nothing", bad.length === 1 && bad[0].end === true && bad[0].ops.length === 0, JSON.stringify(bad));
    check("a sample too large to say often is not relayed", send("u-builder", Array.from({ length: 200 }, () => ({ id: "lamp", comp: "transform", value: lamp.transform }))).length === 0);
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
