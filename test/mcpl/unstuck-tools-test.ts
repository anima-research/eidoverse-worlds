// The agent's unstuck and respawn tools (mcpl/tools.ts, agent.ts unstuck/respawnAsked): what each sends the authority,
// when the body moves, and what the reply says. Pure: a WorldAgent with no world, its request stubbed; the colliders are
// the headless body's own (mcpl/physics.ts), with a structure floor fitted over the agent.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/mcpl/unstuck-tools-test.ts
import { suite } from "../gate/suite.ts";
import { WorldAgent } from "../../mcpl/agent.ts";
import { handleTool, TOOLS } from "../../mcpl/tools.ts";
import { collidersReady } from "../../mcpl/physics.ts";
import { noWorldUrl } from "../harness/no-world.ts";
import { tryUntil } from "../gate/wait.ts";

const { ok, done } = suite("unstuck-tools");
const textOf = (r: any) => String(r?.content?.[0]?.text ?? "");
const ctxOf = (agent: any): any => ({ agent, canPush: () => false, heldActivity: [], cursor: { caughtUpTo: null } });

await tryUntil("the headless colliders load", () => collidersReady(), { ms: 60_000, step: 100 });
const C: any = await import("../../client/lib/colliders.js");

function agentAt(pos: [number, number, number], answer: (verb: string, args: any) => any = () => ({ ok: true })) {
  const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() });
  ag.pos.x = pos[0]; ag.pos.y = pos[1]; ag.pos.z = pos[2];
  const sent: { verb: string; args: any }[] = [];
  ag.request = async (verb: string, args: any) => { sent.push({ verb, args }); return answer(verb, args); };
  ag.replica = { st: { entities: { "@world": { c: { spawn: { pos: [5, 0, -3], yaw: 1.5 } } } } } };
  return { ag, sent };
}
const roof = (y0: number, y1: number) => C.fitStructureBoxes("roof", [{ x0: -4, y0, z0: -4, x1: 4, y1, z1: 4, kind: "floor" }], { position: [0, 0, 0] });

{ roof(3, 3.4); const { ag, sent } = agentAt([1, 0, 1], (v, a) => ({ ok: true, at: a.to }));
  const r = await handleTool(ctxOf(ag), "unstuck", {});
  ok(!r.isError && sent.length === 1 && sent[0].verb === "move" && sent[0].args.teleport === undefined && sent[0].args.to[1] === 3.4 && sent[0].args.to[0] === 1,
    "A1 walled in under a roof: unstuck asks the authority for an ordinary walk (no teleport) onto its top", sent);
  ok(ag.pos.y === 3.4 && /up onto the top/.test(textOf(r)), "A2 …and on ok the body is there, and the reply says so", { y: ag.pos.y, t: textOf(r) }); }

{ roof(3, 3.4); const { ag, sent } = agentAt([1, 0, 1], () => ({ ok: false, refused: { code: "solid", reason: "the roof is in the way", fix: "walk around it" } }));
  const r = await handleTool(ctxOf(ag), "unstuck", {});
  ok(r.isError === true && ag.pos.y === 0 && sent.length === 1 && /the roof is in the way/.test(textOf(r)) && /respawn/.test(textOf(r)),
    "A3 the authority refuses: the body stays, the reply gives its reason and names respawn", { y: ag.pos.y, t: textOf(r) }); }

{ C.removeStructureBoxes("roof"); const { ag, sent } = agentAt([1, 0, 1]);
  const r = await handleTool(ctxOf(ag), "unstuck", {});
  ok(!r.isError && sent.length === 0 && /don't look stuck/.test(textOf(r)), "A4 nothing holds the body: nothing is sent, and the reply says it isn't stuck", { sent, t: textOf(r) }); }

{ roof(6, 6.5); const { ag, sent } = agentAt([1, 0, 1]);
  const r = await handleTool(ctxOf(ag), "unstuck", {});
  ok(sent.length === 0 && /don't look stuck/.test(textOf(r)), "A5 a roof 6.5 m up is past one authority step (4 m): not looked for, nothing sent", { sent, t: textOf(r) });
  C.removeStructureBoxes("roof"); }

{ roof(3, 3.4); const { ag, sent } = agentAt([1, 0, 1]); ag.setOccupant({ to: "bench.seat" });
  const r = await handleTool(ctxOf(ag), "unstuck", {});
  const r2 = await handleTool(ctxOf(ag), "respawn", {});
  ok(r.isError === true && r2.isError === true && sent.length === 0 && /detach first/.test(textOf(r)) && /detach first/.test(textOf(r2)),
    "A6 seated: neither tool moves the body; both say detach first", { sent, a: textOf(r), b: textOf(r2) });
  C.removeStructureBoxes("roof"); }

{ const { ag, sent } = agentAt([20, 0, 20], (v, a) => ({ ok: true, at: a.to }));
  const r = await handleTool(ctxOf(ag), "respawn", {});
  ok(sent.length === 1 && sent[0].verb === "move" && sent[0].args.teleport === true && sent[0].args.reason === undefined && JSON.stringify(sent[0].args.to) === "[5,0,-3]",
    "B1 respawn asks for a teleport to the arrival place, with no reason (below-bounds is for a fall)", sent);
  ok(!r.isError && ag.pos.x === 5 && ag.pos.z === -3 && ag.yaw === 1.5 && /arrival place/.test(textOf(r)), "B2 …and on ok the body is there, facing the spawn's way", { pos: [ag.pos.x, ag.pos.z], yaw: ag.yaw, t: textOf(r) }); }

{ const { ag, sent } = agentAt([20, 0, 20], () => ({ ok: false, refused: { code: "holding", reason: "you're holding cup; a teleport can't carry things", fix: "put it down first" } }));
  const r = await handleTool(ctxOf(ag), "respawn", {});
  ok(r.isError === true && sent.length === 1 && ag.pos.x === 20 && /holding cup/.test(textOf(r)), "B3 the authority refuses (holding): asked first, so the body stays where it was", { x: ag.pos.x, t: textOf(r) }); }

{ const { ag, sent } = agentAt([20, -50, 20], (v, a) => ({ ok: true, at: a.to }));
  ag.replica.st.entities["@world"].c.bounds = { min: [-100, -10, -100], max: [100, 100, 100] };
  await ag.respawnFell();
  ok(sent.length === 1 && sent[0].args.reason === "below-bounds" && sent[0].args.teleport === true, "B4 a fall still sends its reason (the same path, unchanged)", sent); }

{ const names = TOOLS.map((t: any) => t.name);
  const u = TOOLS.find((t: any) => t.name === "unstuck"), p = TOOLS.find((t: any) => t.name === "respawn");
  ok(names.includes("unstuck") && names.includes("respawn") && u?.annotations?.readOnlyHint === false && p?.annotations?.readOnlyHint === false,
    "C1 both tools are listed, each with its annotations (not read-only)", { u: u?.annotations, p: p?.annotations }); }

done();
