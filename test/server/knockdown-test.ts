// gate: needs=EIDOVERSE_DIR
import { helloOf } from "../../shared/protocol/hello.js";
// Headless bodies are pushable: the WorldAgent's knockdown semantics, against
// a real scratch sequencer. The agent's own headless sim tumbles it, so it
// must (1) CONSENT, (2) land displaced the way the shove was taking it,
// (3) slump visibly (clip ragdoll + a simulated pose, not the canned
// DOWNED_POSE fallback), (4) perceive the event, and (5) stand up clean when
// it decides to move.
//
//   bun test/server/knockdown-test.ts        (boots its own scratch sequencer, the world founded)
// or against a door you run, naming a world it already has (WORLD; nothing founds one for you):
//   WORLD=<w> WORLD_URL=ws://localhost:8996/ws WORLD_TOKEN=test-door JOIN_TOKEN=test-door bun run test/server/knockdown-test.ts

// Bun caches transpiled module graphs globally by content, so a stale
// plugin-resolved path can bypass onResolve and leave the headless sim
// "unavailable" — this suite would then measure the canned-slump fallback.
// It reaches the plugin indirectly (WorldAgent -> physics.ts), so it re-runs
// itself with the cache off.
if (process.env.__EIDO_TEST_CACHE_OFF !== '1') {
  const child = Bun.spawnSync({
    cmd: [process.execPath, import.meta.path, ...process.argv.slice(2)],
    env: {
      ...process.env,
      BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
      __EIDO_TEST_CACHE_OFF: '1',
    },
    stdout: 'inherit',
    stderr: 'inherit',
  });
  process.exit(child.exitCode ?? 1);
}

const { WorldAgent } = await import("../../mcpl/agent.ts");
const { tryUntil, pause } = await import("../gate/wait.ts");
const { DRAG_SILENCE_MS } = await import("../../shared/protocol/phys-const.js");

const W = process.env.WORLD ?? `kd-${Math.random().toString(36).slice(2, 8)}`;   // WORLD: the door's own world (bot #318)
console.log(`[knockdown] world ${W}${process.env.WORLD_URL ? ` at ${process.env.WORLD_URL}` : " (scratch sequencer)"}`);
// its own scratch sequencer (a free port, scratch WORLDS_DIR) with the world founded: joining never founds one
const { scratchSequencer } = await import("../harness/harness.ts");
const H = process.env.WORLD_URL ? null : await scratchSequencer("knockdown", { worlds: [W], serverEnv: { SKIP_OPT_SWEEP: "1" } });
const URL = process.env.WORLD_URL ?? `ws://127.0.0.1:${H!.PORT}/ws`;
const TOKEN = process.env.JOIN_TOKEN ?? "";

let passed = 0, failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`); }
};
if (process.env.WORLD) check(`WORLD=${process.env.WORLD} names the world this run joins`, W === process.env.WORLD, `joined ${W}`);   // bot #318
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// a "human" — a bare socket that joins, watches, and throws its weight around. The relay forwards a shove or a drag only
// between bodies whose last frames it has, within reach (server/messages.ts bodyRefusal), so `near` publishes a pose
// beside the target first; `errors` collects the relay's refusals (a refused shove is answered, never silently dropped)
type Human = { ws: WebSocket; send: (m: any) => void; close: () => void; errors: string[]; near: (who: { name: string; pos: { x: number; y: number; z: number }; people: Map<string, any> }) => Promise<void> };
function human(name: string): Promise<Human> {
  return new Promise((res) => {
    const ws = new WebSocket(`${URL}?name=${name}`);
    const errors: string[] = [];
    const seen = new Map<string, number[]>();   // the relay's frames as this socket hears them: id -> last p
    const send = (m2: any) => ws.send(JSON.stringify(m2));
    ws.onopen = () => ws.send(JSON.stringify({ type: "join", hello: helloOf(), world: W, id: name, token: TOKEN, replica: true }));
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.type === "error") errors.push(String(m.error));
      if (m.type === "frame") for (const [id, p] of Object.entries(m.poses ?? {}) as [string, any][]) if (Array.isArray(p?.p)) seen.set(id, p.p);
      if (m.type === "snapshot") for (const o of m.present ?? []) { const q = o?.pose?.p; if (Array.isArray(q)) seen.set(o.id, q); }
      if (m.type === "snapshot") res({
        ws, send, errors,
        close: () => ws.close(),
        // the range check (bodyRefusal) reads both bodies' last frames at the relay: wait until the relay has relayed
        // ours beside the target (the target hears it) and the target's own at where it now is (we hear it). In a world
        // without BODY_RANGE, as here, neither is read; the wait is for a world with a range (G4-178)
        near: async (who) => {
          const p = [who.pos.x - 1, 0, who.pos.z];
          send({ type: "pose", pose: { p, yaw: 0, speed: 0, clip: "idle" } });
          const at = (q: any, x: number, z: number, tol: number) => Array.isArray(q) && Math.hypot(q[0] - x, q[2] - z) < tol;
          const ok = await tryUntil(`${name}'s frame and ${who.name}'s are both relayed`, () =>
            at(who.people.get(name)?.pose?.p, p[0], p[2], 0.01) && at(seen.get(who.name), who.pos.x, who.pos.z, 0.5), { ms: 3000, step: 25 });
          check(`(setup) the relay has ${name}'s frame beside ${who.name}, and ${who.name}'s where it is`, !!ok,
            `ours as ${who.name} heard it ${JSON.stringify(who.people.get(name)?.pose?.p)}; theirs as we heard it ${JSON.stringify(seen.get(who.name))} vs ${who.pos.x.toFixed(2)},${who.pos.z.toFixed(2)}`);
        },
      });
    };
  });
}
// a positive shove's wait, and a refused one's: as long, ending early only on the relay's refusal
const settleOrRefused = async (h: Human, n0: number, ms = 2500) => { await tryUntil("the relay refuses the shove", () => h.errors.length !== n0, { ms, step: 50 }); };
// observed phases, not fixed sleeps (bot #333 217): a grab is re-sent until the body is limp and has taken it
const grabbed = (h: Human, ag: any, name: string) => tryUntil(`${name} is limp and held`, () => {
  if (ag.draggedBy) return true; h.send({ type: "bodydrag", target: name, grab: { joint: "head" } }); return false;
}, { ms: 6000, step: 250 });

console.log("knockdown (headless bodies are pushable):\n");

const events: string[] = [];
const ag = new WorldAgent({ url: URL, name: "kd-bot", world: W });
// as the host reads it: an act is `* who text` (mcpl/net-server.ts), so the shover's name is its who
(ag as any).onEvent = (e: any) => { if (e?.text) events.push(e.kind === "act" ? `* ${e.who} ${e.text}` : String(e.text)); };
const floored = (from = 0) => events.slice(from).some((t) => /^\* \S*shover\S* knocks you over$/.test(t));   // an act by the shover, never speech
await ag.connect();
await sleep(400);
const h = await human("shover");
await sleep(400);

// 1. a shove along +x: the REAL tumble — sim pose, displaced along the lean, lying
// (a push is a puppet ragdoll lean, or the door's body shove under the target's consent; a blast's shove is 2b's)
await h.near(ag);
const before = { x: ag.pos.x, z: ag.pos.z };
h.send({ type: "puppet", target: "kd-bot", ragdoll: { lean: [3, 0, 0] } });
await tryUntil("the shove floors the agent, displaced along the lean, and it perceives it", () => ag.clip === "ragdoll" && ag.heldPose != null && Object.keys(ag.heldPose).length >= 10 && ag.pos.x > before.x + 0.2 && ag.pos.y < -0.2 && floored(), { ms: 2500 });
check("a shove knocks the agent down", ag.clip === "ragdoll" && ag.heldPose != null, `clip=${ag.clip}`);
check("...with a SIMULATED pose, not the canned slump",
  ag.heldPose != null && Object.keys(ag.heldPose).length >= 10,
  `bones=${ag.heldPose ? Object.keys(ag.heldPose).length : 0}`);
check("...displaced along the lean", ag.pos.x > before.x + 0.2, `Δx=${(ag.pos.x - before.x).toFixed(2)}`);
check("...lying, not standing (root followed the hips down)", ag.pos.y < -0.2, `y=${ag.pos.y.toFixed(2)}`);
check("...and the agent PERCEIVED it, as the shover's act", floored(), events.join(" | "));

// 2. walking stands it up clean — no zombie-walk slump
const downedOffset = ag.pos.y - ag.heightAt(ag.pos.x, ag.pos.z);
await ag.walkTo(ag.pos.x + 1, ag.pos.z, false, 10_000);
check("walking sheds the slump", ag.clip !== "ragdoll" && ag.heldPose == null, `clip=${ag.clip}`);
// #17, pinned as a regression: a lying rig's root sits its hips offset BELOW
// the contact surface (about −0.68 on a flat disc, by design), and a
// self-authored walk is what reasserts the terrain clamp. The downward half
// is pinned above; this is the way back up.
check("...and the walk reasserts the terrain clamp — offset back to 0.00m",
  Math.abs(ag.pos.y - ag.heightAt(ag.pos.x, ag.pos.z)) < 0.01,
  `was ${downedOffset.toFixed(2)}m, now ${(ag.pos.y - ag.heightAt(ag.pos.x, ag.pos.z)).toFixed(2)}m`);

// 2b. a shove the AUTHORITY delivered — a blast (force) or an admitted shove — arrives in the body inbox, not as a puppet:
// it floors the agent along its lean the same way
{ const b = { x: ag.pos.x, z: ag.pos.z };
  ag.bodyInbox([{ type: "body", from: "shover", kind: "shove", cls: "shove", consent: "standing", spec: { lean: [-3, 0, 0] } }]);
  await tryUntil("the inbox shove floors the agent along -x", () => ag.clip === "ragdoll" && ag.pos.x < b.x - 0.2, { ms: 2500 });
  check("a shove from the body inbox (a blast's) knocks the agent down along its lean", ag.clip === "ragdoll" && ag.pos.x < b.x - 0.2, `clip=${ag.clip} Δx=${(ag.pos.x - b.x).toFixed(2)}`);
  await ag.walkTo(ag.pos.x + 1, ag.pos.z, false, 10_000); }

// 3. directed shove over the puppet wire: the tumble travels along the lean
await h.near(ag);
const b2 = { x: ag.pos.x, z: ag.pos.z };
const shove3At = events.length;   // this shove's notice, not an earlier one
h.send({ type: "puppet", target: "kd-bot", ragdoll: { lean: [0, 0, 3] } });
await tryUntil("the directed shove floors the agent downwind, named", () => ag.clip === "ragdoll" && ag.pos.z > b2.z + 0.3 && floored(shove3At), { ms: 2500 });
check("a directed shove floors it downwind", ag.clip === "ragdoll" && ag.pos.z > b2.z + 0.3,
  `clip=${ag.clip} Δz=${(ag.pos.z - b2.z).toFixed(2)}`);
check("...and named the shover", floored(shove3At), events.slice(shove3At).join(" | "));

// 4. consent: the body's move gate off turns every shove away at the relay, completely
const sw = await (ag as any).request("consent", { move: false });
check("the agent's move gate is set off", sw?.ok === true, JSON.stringify(sw));
ag.setPose(null);
await sleep(300);
await h.near(ag);
const b3 = { x: ag.pos.x, z: ag.pos.z }, e3 = h.errors.length;
h.send({ type: "puppet", target: "kd-bot", ragdoll: { lean: [3, 0, 0] } });
await settleOrRefused(h, e3);
await pause("past the refusal: a delivered shove would have landed by now", 600);
check("move off: the relay refuses the shove", h.errors.length > e3, JSON.stringify(h.errors.slice(e3)));
check("move off: unmoved and standing",
  ag.clip !== "ragdoll" && Math.hypot(ag.pos.x - b3.x, ag.pos.z - b3.z) < 0.01,
  `clip=${ag.clip}`);

// 5. (no row: a push is presence, never in the log, so a late joiner has nothing to replay)
ag.close?.();
await sleep(200);

// 6. drag release with a nail: the agent's OWN sim hangs the body for real —
// not a held pose pretending, a live Verlet with the pin enforced
const ag3 = new WorldAgent({ url: URL, name: "kd-bot3", world: W });
await ag3.connect();
const ev3: string[] = []; (ag3 as any).onEvent = (e: any) => { if (e?.kind === "act") ev3.push(`${e.who}: ${e.text}`); };
await sleep(400);
await h.near(ag3);
h.send({ type: "puppet", target: "kd-bot3", ragdoll: { lean: [2, 0, 0] } });
await grabbed(h, ag3, "kd-bot3");
h.send({ type: "bodydrag", target: "kd-bot3", pose: {}, p: [ag3.pos.x, 1.2, ag3.pos.z], yaw: 0 });
await tryUntil("the drag sample lifts the body", () => Math.abs(ag3.pos.y - 1.2) < 1e-6, { ms: 3000 });
h.send({ type: "bodydrag", target: "kd-bot3", end: true, pinAt: { joint: "head", at: [ag3.pos.x, 1.9, ag3.pos.z] } });
await pause("the nailed body has had its time to fall, were the nail not holding it", 2500);
check("released with a nail: the agent's sim HANGS the body",
  ag3.pins.size === 1 && ag3.pos.y > -0.3, `pins=${ag3.pins.size} y=${ag3.pos.y.toFixed(2)}`);
// a dead sim passes the row above too (the drag sample left at 1.2, the nail set): so watch it step, still held (G6-086)
{ const frames = new Set<unknown>(); let low = Infinity;
  await tryUntil("the nailed body's own sim steps 10 more frames", () => { frames.add(ag3.heldPose); low = Math.min(low, ag3.pos.y); return frames.size > 10; }, { ms: 3000, step: 20 });
  check("...its own sim keeps stepping it, still nailed, hung off the drag's root",
    frames.size > 10 && ag3.pins.size === 1 && low > -0.3 && Math.abs(ag3.pos.y - 1.2) > 0.1,
    `frames=${frames.size} pins=${ag3.pins.size} lowest y=${low.toFixed(2)} y=${ag3.pos.y.toFixed(2)}`); }
check("...and told, as the dragger's acts: taken hold of, then nailed",
  ev3.some((t) => /^\S*shover\S*: takes hold of your limp body/.test(t)) && ev3.some((t) => /^\S*shover\S*: nails part of you in place/.test(t)), ev3.join(" | "));
h.send({ type: "bodydrag", target: "kd-bot3", unpin: { joint: "head" } });
await tryUntil("the unpinned body comes down off the nail", () => ag3.pins.size === 0 && ag3.pos.y < 0.7, { ms: 2500 });
// A body released dead-still from a vertical head-hang drops feet-first and
// can LAND STANDING — the solver has no reason to invent a stumble. So the
// assertion is "came down off the nail", not "ended lying": no longer
// suspended anywhere near the pin height.
check("nail pulled: it comes down off the nail",
  ag3.pins.size === 0 && ag3.pos.y < 0.7, `y=${ag3.pos.y.toFixed(2)}`);
ag3.close?.();

// 6b. an unpin can ride an end (house 6340433633 Q3): both apply, the nail and the release
const ag5 = new WorldAgent({ url: URL, name: "kd-bot5", world: W });
await ag5.connect();
await sleep(400);
await h.near(ag5);
h.send({ type: "puppet", target: "kd-bot5", ragdoll: { lean: [2, 0, 0] } });
await grabbed(h, ag5, "kd-bot5");
h.send({ type: "bodydrag", target: "kd-bot5", end: true, pinAt: { joint: "head", at: [ag5.pos.x, 1.9, ag5.pos.z] } });
await tryUntil("the nail is in", () => ag5.pins.size === 1 && (ag5 as any).draggedBy == null, { ms: 3000 });
check("(6b setup) the nail is in before the unpin", ag5.pins.size === 1, `pins=${ag5.pins.size}`);
await grabbed(h, ag5, "kd-bot5");
const draggedMid = (ag5 as any).draggedBy;
h.send({ type: "bodydrag", target: "kd-bot5", end: true, unpin: { joint: "head" } });
await tryUntil("the nail comes out and the drag ends", () => ag5.pins.size === 0 && (ag5 as any).draggedBy == null, { ms: 800 });
check("an unpin sent with an end: the nail comes out AND the drag ends",
  draggedMid != null && ag5.pins.size === 0 && (ag5 as any).draggedBy == null, `draggedMid=${draggedMid} pins=${ag5.pins.size} draggedBy=${(ag5 as any).draggedBy}`);
ag5.close?.();

// 7. explicit release carries a FINAL root sample. The dragger streams at
// ~15Hz, so the hand can move between the last ordinary sample and release.
// Browser targets apply end.p before rebuilding their sim; agents must not
// combine a stale root with the release's fresh pose/sim state.
const ag4 = new WorldAgent({ url: URL, name: "kd-bot4", world: W });
await ag4.connect();
await sleep(400);
await h.near(ag4);
h.send({ type: "puppet", target: "kd-bot4", ragdoll: { lean: [2, 0, 0] } });
await grabbed(h, ag4, "kd-bot4");
const held = { head: [0, 0, 0, 1] };
const first = [ag4.pos.x, -0.31, ag4.pos.z];
h.send({ type: "bodydrag", target: "kd-bot4", pose: held, p: first, yaw: 0 });
await tryUntil("the drag sample lands", () => JSON.stringify(ag4.heldPose) === JSON.stringify(held), { ms: 3000 });
let releaseStart: number[] | null = null;
(ag4 as any).settleFromDrag = async () => { releaseStart = [ag4.pos.x, ag4.pos.y, ag4.pos.z]; };
// A downed avatar root is legitimately below terrain by its hips offset; the
// release must preserve that world-space root rather than clamp or reinterpret it.
const final = [first[0] + 3.0, -0.48, first[2] - 2.0];
h.send({ type: "bodydrag", target: "kd-bot4", end: true, pose: {}, p: final, yaw: 0.7 });
await tryUntil("the release lands", () => releaseStart !== null, { ms: 3000 });
check("explicit release applies the final authoritative root before settlement",
  !!releaseStart && releaseStart.every((v, i) => Math.abs(v - final[i]) < 1e-6),
  `started=${JSON.stringify(releaseStart)} final=${JSON.stringify(final)}`);
check("...and applies the release yaw", Math.abs(ag4.yaw - 0.7) < 1e-6, `yaw=${ag4.yaw}`);
check("...and an empty release pose does not wipe the last real pose",
  JSON.stringify(ag4.heldPose) === JSON.stringify(held), `pose=${JSON.stringify(ag4.heldPose)}`);
ag4.close?.();

// 8. a dragger who goes quiet: the body takes itself back after DRAG_SILENCE_MS and settles from where it was left
const ag6 = new WorldAgent({ url: URL, name: "kd-bot6", world: W });
await ag6.connect();
await h.near(ag6);
h.send({ type: "puppet", target: "kd-bot6", ragdoll: { lean: [2, 0, 0] } });
await grabbed(h, ag6, "kd-bot6");
let settled: { at: number; pose: unknown } | null = null;
(ag6 as any).settleFromDrag = async (pose: unknown) => { settled = { at: Date.now(), pose }; };
const quietPose = { head: [0, 0, 0, 1] };
h.send({ type: "bodydrag", target: "kd-bot6", pose: quietPose, p: [ag6.pos.x, -0.31, ag6.pos.z], yaw: 0 });
const sampled = !!(await tryUntil("the last drag sample lands", () => JSON.stringify(ag6.heldPose) === JSON.stringify(quietPose), { ms: 3000 }));
const lastSample = (ag6 as any).dragAt as number;
await tryUntil("the silent drag lets go", () => settled !== null, { ms: DRAG_SILENCE_MS + 5000 });
check("a dragger silent past DRAG_SILENCE_MS lets go: the body is no longer held, and settles from where it was left",
  sampled && !!settled && (ag6 as any).draggedBy == null && settled.pose === null && settled.at - lastSample >= DRAG_SILENCE_MS,
  `sampled=${sampled} settled=${JSON.stringify(settled)} after ${settled ? settled.at - lastSample : "-"} ms (silence ${DRAG_SILENCE_MS} ms) draggedBy=${(ag6 as any).draggedBy}`);
ag6.close?.();

h.close();
console.log(`\n${passed} passed, ${failed} failed`);
await H?.cleanup(failed ? 1 : 0);
process.exit(failed ? 1 : 0);
