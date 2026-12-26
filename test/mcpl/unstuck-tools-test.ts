// The agent's unstuck and respawn tools (mcpl/tools.ts, agent.ts unstuck/respawnAsked): what each sends the authority,
// when the body moves, and what the reply says. A WorldAgent with no world, its request stubbed (AR1: the real authority,
// in process); the colliders are the headless body's own (mcpl/physics.ts), with structure floors fitted round the agent.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/mcpl/unstuck-tools-test.ts
import { suite } from "../gate/suite.ts";
import { WorldAgent } from "../../mcpl/agent.ts";
import { handleTool, nearestTool } from "../../mcpl/tools.ts";
import { collidersReady } from "../../mcpl/physics.ts";
import { REACH } from "../../shared/unstuck.js";
import { noWorldUrl } from "../harness/no-world.ts";
import { tryUntil } from "../gate/wait.ts";

const { ok, done } = suite("unstuck-tools");
const textOf = (r: any) => String(r?.content?.[0]?.text ?? "");
const ctxOf = (agent: any): any => ({ agent, canPush: () => false, heldActivity: [], cursor: { caughtUpTo: null } });

await tryUntil("the headless colliders load", () => collidersReady(), { ms: 60_000, step: 100 });
const C: any = await import("../../client/lib/colliders.js");

function agentAt(pos: [number, number, number], answer: (verb: string, args: any) => any = () => ({ ok: true })) {
  const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() });
  ag.pos.x = pos[0]; ag.pos.y = pos[1]; ag.pos.z = pos[2]; ag.stampRoot();   // a body that has stood here a step: support() reads its grounded
  const sent: { verb: string; args: any }[] = [];
  ag.request = async (verb: string, args: any) => { sent.push({ verb, args }); return answer(verb, args); };
  ag.replica = { st: { entities: { "@world": { c: { spawn: { pos: [5, 0, -3], yaw: 1.5 } } } } } };
  return { ag, sent };
}
const roof = (y0: number, y1: number) => C.fitStructureBoxes("roof", [{ x0: -4, y0, z0: -4, x1: 4, y1, z1: 4, kind: "floor" }], { position: [0, 0, 0] });
// a floor-kind box the feet stand inside (a floor never shoves, so only the box holds them), w wide, 0..top
const plinth = (w: number, top: number) => C.fitStructureBoxes("plinth", [{ x0: -w / 2, y0: 0, z0: -w / 2, x1: w / 2, y1: top, z1: w / 2, kind: "floor" }], { position: [0, 0, 0] });
const noSlab = () => C.removeStructureBoxes("plinth");

{ plinth(8, 3); const { ag, sent } = agentAt([1, 0, 1], (v, a) => ({ ok: true, at: a.to }));
  const r = await handleTool(ctxOf(ag), "unstuck", {});
  ok(!r.isError && sent.length === 1 && sent[0].verb === "move" && sent[0].args.teleport === undefined && sent[0].args.to[1] === 3 && sent[0].args.to[0] === 1,
    "A1 feet inside a floor box (0..3): unstuck asks the authority for an ordinary walk (no teleport) onto its top", sent);
  ok(ag.pos.y === 3 && /You're now standing on top of what you were stuck in/.test(textOf(r)), "A2 …and on ok the body is there, and the reply says so", { y: ag.pos.y, t: textOf(r) });
  ok(JSON.stringify(ag.trackAt) === "[1,3,1]" && ag.trackArrived === true, "A8 …and the authority's place for it is where it went (trackAt), so the next walk starts there", { trackAt: ag.trackAt, arrived: ag.trackArrived }); }

{ const { ag } = agentAt([1, 0, 1], (v, a) => ({ ok: true, at: a.to })); ag.clip = "ragdoll"; ag.heldPose = { hips: [0, 0, 0, 1] }; ag.heldPoseAuthored = false;
  await handleTool(ctxOf(ag), "unstuck", {});
  ok(ag.clip === "idle" && ag.heldPose === null && ag.pos.y === 3, "A9 a limp body is got up when it is moved out (no ragdoll copying it back)", { clip: ag.clip, held: ag.heldPose, y: ag.pos.y }); }

{ const { ag, sent } = agentAt([1, 0, 1], () => ({ ok: false, refused: { code: "too-fast", reason: "that's 3 m; right now your body can cover 1 m", fix: "walk there in steps, or move {to, teleport: true}" } }));
  const r = await handleTool(ctxOf(ag), "unstuck", {});
  ok(r.isError === true && ag.pos.y === 0 && sent.length === 1 && /your body can cover 1 m/.test(textOf(r)) && /Respawn takes you back/.test(textOf(r)) && !/teleport/.test(textOf(r)),
    "A3 the authority refuses: the body stays, the reply gives its reason and names respawn, and never passes on a fix that says teleport", { y: ag.pos.y, t: textOf(r) });
  const late = agentAt([1, 0, 1], () => ({ ok: false, refused: { code: "timeout", reason: "no answer in 15 s", mayHaveLanded: true } }));
  const t = textOf(await handleTool(ctxOf(late.ag), "unstuck", {}));
  ok(/may still land/.test(t) && !/refused/.test(t) && late.ag.pos.y === 0, "A10 a timeout that may still land says so, never 'refused' (the person's words)", t); }

noSlab();
{ roof(3, 3.4); const { ag, sent } = agentAt([1, 0, 1]);
  const r = await handleTool(ctxOf(ag), "unstuck", {});
  ok(!r.isError && sent.length === 1 && sent[0].args.teleport === undefined && JSON.stringify(sent[0].args.to) === "[1,0,1]" && ag.pos.y === 0 && /You're not stuck/.test(textOf(r)), "A4 walled in under a roof, nothing holding the body and the world agreeing: it isn't lifted, and the reply says it isn't stuck", { sent, t: textOf(r) });
  C.removeStructureBoxes("roof"); }

{ plinth(30, 4.5); const { ag, sent } = agentAt([1, 0, 1]);
  const r = await handleTool(ctxOf(ag), "unstuck", {});
  ok(r.isError === true && sent.length === 0 && /Nothing near you is free/.test(textOf(r)), "A5 feet inside a floor box whose top is 4.5 m up, past one authority walk (4 m): not looked for, nothing sent, respawn named", { sent, t: textOf(r) });
  noSlab(); }

{ plinth(8, 3); const { ag, sent } = agentAt([1, 0, 1]); ag.flight = { phase: "SOAR" };
  const r = await handleTool(ctxOf(ag), "unstuck", {});
  ok(r.isError === true && sent.length === 0 && ag.pos.y === 0 && /flying/.test(textOf(r)), "A7 flying: nothing holds the body, nothing is sent, and the reply says land first", { sent, t: textOf(r) });
  ag.flight = null; noSlab(); }

{ const { ag, sent } = agentAt([1, 0.9, 1]); ag.grounded = false;
  const t = textOf(await handleTool(ctxOf(ag), "unstuck", {}));
  ok(sent.length === 0 && ag.pos.y === 0.9 && /not stuck: you're in the air/.test(t), "A11 0.9 m over open ground, mid-jump or falling: not stuck either, nothing sent (not 'nothing near you is free')", { sent, t }); }

{ plinth(8, 3); const { ag, sent } = agentAt([1, 0, 1]); ag.setOccupant({ to: "bench.seat" });
  const r = await handleTool(ctxOf(ag), "unstuck", {});
  const r2 = await handleTool(ctxOf(ag), "respawn", {});
  ok(r.isError === true && r2.isError === true && sent.length === 0 && ag.pos.y === 0,
    "A6 seated: neither tool asks the authority or moves the body", { sent, a: textOf(r), b: textOf(r2) });
  noSlab(); }

{ plinth(8, 3); const { ag, sent } = agentAt([1, 0, 1]); ag.feetSettling = true;
  const t = textOf(await handleTool(ctxOf(ag), "unstuck", {}));
  ok(sent.length === 0 && ag.pos.y === 0 && /still loading/.test(t), "A12 held mid-air while its ground loads (feetSettling, #488): nothing looked for or sent, the reply says wait", { sent, t });
  ag.feetSettling = false; noSlab(); }

{ plinth(7.2, 6); C.fitStructureBoxes("ledge", [{ x0: 3.7, y0: 0, z0: -10, x1: 10, y1: 0.5, z1: 10, kind: "floor" }], { position: [0, 0, 0] });
  const { ag, sent } = agentAt([0, 0, 0]); ag.trackAt = [-0.3, 0, 0]; ag.trackArrived = true;
  const t = textOf(await handleTool(ctxOf(ag), "unstuck", {}));
  const to = sent[0]?.args?.to ?? [];
  ok(sent.length === 1 && Math.hypot(to[0] + 0.3, to[1], to[2]) <= REACH, "A13 AR1's ledge, the authority having the body 0.3 m behind its feet (trackAt): the ledge spot (4.2 m from there) is past one walk, so the walk asked is one within it (no too-fast)", { sent, t });
  noSlab(); C.removeStructureBoxes("ledge"); }

{ const { ag, sent } = agentAt([20, 0, 20], (v, a) => ({ ok: true, at: a.to })); const wire: any[] = [];
  ag.ws = { send: (m: string) => wire.push(JSON.parse(m)) }; ag.clip = "ragdoll"; ag.draggedBy = "olive"; ag.pins.set("hips", [20, 0, 20]);
  await handleTool(ctxOf(ag), "respawn", {});
  ok(ag.pos.x === 5 && ag.draggedBy === null && ag.pins.size === 0 && wire.some((m) => m.type === "bodydrag" && m.target === "olive" && m.end === true),
    "B5 dragged and pinned: an agreed respawn breaks free as a walk does (the dragger told, no drag frame copies the body back)", { x: ag.pos.x, by: ag.draggedBy, pins: ag.pins.size, wire }); }

{ const { ag, sent } = agentAt([20, 0, 20], (v, a) => ({ ok: true, at: a.to }));
  const r = await handleTool(ctxOf(ag), "respawn", {});
  ok(sent.length === 1 && sent[0].verb === "move" && sent[0].args.teleport === true && sent[0].args.reason === undefined && JSON.stringify(sent[0].args.to) === "[5,0,-3]",
    "B1 respawn asks for a teleport to the arrival place, with no reason (below-bounds is for a fall)", sent);
  ok(!r.isError && ag.pos.x === 5 && ag.pos.z === -3 && ag.yaw === 1.5 && /arrival place/.test(textOf(r)), "B2 …and on ok the body is there, facing the spawn's way", { pos: [ag.pos.x, ag.pos.z], yaw: ag.yaw, t: textOf(r) }); }

{ const { ag, sent } = agentAt([20, 0, 20], () => ({ ok: false, refused: { code: "holding", reason: "you're holding cup; a teleport can't carry things", fix: "put it down first" } }));
  const r = await handleTool(ctxOf(ag), "respawn", {});
  ok(r.isError === true && sent.length === 1 && ag.pos.x === 20 && /holding cup/.test(textOf(r)), "B3 the authority refuses (holding): asked first, so the body stays where it was", { x: ag.pos.x, t: textOf(r) }); }

{ const { ag } = agentAt([0, 0, 0]);
  const sp = textOf(await handleTool(ctxOf(ag), "spawn", { query: "cup" }));
  const Sp = textOf(await handleTool(ctxOf(ag), "Spawn", {}));
  ok(/no tool named "spawn"/.test(sp) && /did you mean create\?/.test(sp) && /did you mean create\?/.test(Sp), "H1 the old spawn (it placed a thing) hints at create, what it became, whatever its case", { sp, Sp });
  const near = ["respwan", "respaw", "respawns", "despawn", "rspawn"].map((n) => [n, nearestTool(n)?.[0]]);
  const said = await Promise.all(["respwan", "respaw", "despawn"].map(async (n) => textOf(await handleTool(ctxOf(ag), n, {}))));
  ok(near.every(([, t]) => t !== "respawn") && said.every((t) => !/respawn\?/.test(t)), "H2 no near-miss is ever hinted toward respawn (a guess must not steer anyone into a teleport)", { near, said }); }

// AR1: the walk through the REAL authority (shared/protocol/authority.js request, in process, on a scratch world): a spot on
// the last ring a ledge's height up is judged as an ordinary walk, inside its 4 m (measured in 3D) — not too-fast
{ const { request } = await import("../../shared/protocol/authority.js");
  const { openWorld } = await import("../harness/file-host.ts");
  const { scratch } = await import("../gate/common.ts");
  const root = scratch("unstuck-tools"), call = (actor: string, verb: string, args: any) => request(openWorld(root, "w"), actor, verb, args);
  const made = call("olive", "create-world", { title: "w" });
  plinth(7.2, 6); C.fitStructureBoxes("ledge", [{ x0: 3.7, y0: 0, z0: -10, x1: 10, y1: 0.5, z1: 10, kind: "floor" }], { position: [0, 0, 0] });
  const { ag } = agentAt([0, 0, 0]); const answers: any[] = [];
  ag.request = async (verb: string, args: any) => { const r = call("me", verb, args); answers.push({ verb, args, r }); return r; };
  const arrived = await ag.request("move", { to: [0, 0, 0] });
  const r = await handleTool(ctxOf(ag), "unstuck", {});
  const walk = answers.at(-1);
  ok(made?.ok && arrived?.ok && !r.isError && walk?.r?.ok === true && walk.r.recorded === false && walk.args.teleport === undefined && ag.pos.y === 0.5 && Math.hypot(ag.pos.x, ag.pos.y, ag.pos.z) <= 4,
    "AR1 feet in a 6 m floor box with a 0.5 m ledge past its edge: the real authority takes unstuck's move to the ledge as an ordinary walk (not recorded, no teleport), within 4 m in 3D", { made, arrived, walk, t: textOf(r), pos: [ag.pos.x, ag.pos.y, ag.pos.z] });
  noSlab(); C.removeStructureBoxes("ledge"); }

// LAMP: the feet and the world disagree (a lamp whose post the feet fit beside, and whose box the world has the body inside). The feet's
// colliders hold nothing here; the lamp is the real authority's. The world wins: the body goes back to where the world has it
{ const { request } = await import("../../shared/protocol/authority.js");
  const { openWorld } = await import("../harness/file-host.ts");
  const { scratch } = await import("../gate/common.ts");
  const inLamp = async (arrive: boolean) => {
    const root = scratch("unstuck-lamp"), call = (actor: string, verb: string, args: any) => request(openWorld(root, "w"), actor, verb, args);
    call("olive", "create-world", { title: "w" });
    const lamp = call("olive", "create", { components: { transform: { pos: [0, 1, 0] }, mesh: { shape: "box", size: [1, 2, 1] } } });
    const { ag, sent } = agentAt([0.3, 0, 0]);
    ag.request = async (verb: string, args: any) => { sent.push({ verb, args }); return call("me", verb, args); };
    if (arrive) { call("me", "move", { to: [1.5, 0, 0] }); ag.trackAt = [1.5, 0, 0]; ag.trackArrived = true; }
    return { ag, sent, lamp };
  };
  { const { ag, sent, lamp } = await inLamp(true); const r = await handleTool(ctxOf(ag), "unstuck", {}), t = textOf(r);
    ok(lamp?.ok && !r.isError && ag.pos.x === 1.5 && !/not stuck/.test(t) && /inside/.test(t) && /1\.5/.test(t),
      "L1 the feet are free and the world has them inside a lamp: unstuck asks the world, goes back to where it has the body, and names what it was in", { t, x: ag.pos.x, sent, lamp }); }
  { const { ag, sent } = await inLamp(true); const t = await ag.trackHere();
    ok(t.ok === true && ag.pos.x === 1.5 && /inside/.test(ag.lastWalkNote ?? ""), "L2 a walk begun there isn't refused for ever: it starts from where the world has the body, and says so", { t, x: ag.pos.x, note: ag.lastWalkNote, sent }); }
  { const { ag } = await inLamp(false); const r = await handleTool(ctxOf(ag), "unstuck", {}), t = textOf(r);
    ok(!/not stuck/.test(t) && (r.isError ? /Respawn/.test(t) : Math.hypot(ag.pos.x - 0.3, ag.pos.z) > 0.5), "L3 the same after a reconnect (the world has no place for the body yet): never told it isn't stuck", { t, pos: ag.pos }); }
}

done();
