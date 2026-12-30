/**
 * Whoever reaches for somebody hears what became of it, and never has to guess from silence.
 * A real door (WorldAgent) and the real relay (World, messages.ts pose), joined by an in-process socket with a delay each way.
 *
 *   bun test/mcpl/reach-answer-test.ts
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { mkCheck } from "../harness/harness.ts";
import { noWorldUrl } from "../harness/no-world.ts";
import { tryUntil } from "../gate/wait.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "reach-answer-"));
process.env.WORLDS_DIR = path.join(root, "worlds"); process.env.OPT_DIR = path.join(root, "opt"); process.env.SKIP_OPT_SWEEP = "1"; process.env.JOIN_TOKEN ??= "test-door";
fs.mkdirSync(process.env.WORLDS_DIR, { recursive: true });
const { foundWorld } = await import("../../server/world-log.ts");
const { World } = await import("../../server/world.ts");
const { MESSAGES } = await import("../../server/messages.ts");
const { WorldAgent } = await import("../../mcpl/agent.ts");
const { bodyTagsFor } = await import("../../mcpl/rig-bones.ts");
const { check, tally } = mkCheck();

foundWorld(path.join(process.env.WORLDS_DIR, "touch"), "touch", "olive");
const w: any = new World("touch");
let legs = 0;
const pose = (c: any, p: any) => (MESSAGES as any).pose({ c, ws: c.ws, now: Date.now(), expel() {} }, { type: "pose", pose: structuredClone(p) });
const consent = (c: any, args: any) => { const r = w.log.requestSync(c.actorId, "consent", args); if (!r?.ok) throw new Error(`setup: consent ${JSON.stringify([args, r])}`); return r; };
const person = (id: string, at: number[]) => {
  const c: any = { id, actorId: "u-" + String.fromCharCode(97 + legs % 26).repeat(19) + (legs < 26 ? "a" : "b"), world: w, lastPose: null, spectator: false, surface: "world", avatar: "", gen: ++legs, ws: { send() {} } };
  w.clients.add(c); consent(c, { touch: false }); pose(c, { p: at, yaw: 0 }); w.commitRelayedPoses([id]);
  return c;
};
const range = (r: number | null) => { w.log.live.state().entities["@world"].c["body-default"] = r === null ? {} : { range: r }; };

/** Ann, and an agent 0.6 m from her. `net.lag`: how long a message takes each way. */
async function scene(f: (x: any) => Promise<void>) {
  w.clients.clear();
  const ann = person("Ann", [0, 0, 0]), leg = person("me", [0.6, 0, 0]), net = { lag: 2 }, heard: string[] = [];
  const ag: any = new WorldAgent({ name: "me", world: "touch", url: noWorldUrl() });
  ag.joined = true; ag.pos.x = 0.6; ag.pos.y = 0; ag.pos.z = 0;
  ag.people.set("Ann", { id: "Ann", avatar: "", pose: { p: [0, 0, 0], yaw: 0 } }); ag.actorIds.set("Ann", ann.actorId);
  ag.reaching.refreshReachReading = async () => {}; ag.reaching.solveReachEntry = () => ({ state: "pending" });   // where the arm goes is agent-reach-test's
  ag.onEvent = (e: any) => { if (e.kind === "act") heard.push(e.text); };
  leg.ws.send = (d: string) => { const m = JSON.parse(d); if (m.type === "body-inbox") setTimeout(() => ag.bodyInbox(m.messages), net.lag); };
  ag.ws = { readyState: 1, close() {}, send: (d: string) => { const m = JSON.parse(d); if (m.type === "pose") setTimeout(() => { if (w.clients.has(leg)) pose(leg, m.pose); }, net.lag); } };
  const tick = setInterval(() => ag.sendPoseNow(), 100);
  const reach = async (t: any = shoulder, limb = "rightHand") => {
    const r = await ag.reach(limb, t);
    return { ok: r.ok, text: r.text as string, relayed: !!leg.lastPose?.reach?.[limb], holds: ag.reaches.has(limb) };
  };
  const told = (re: RegExp) => tryUntil(`the agent hears ${re}`, () => heard.find((t) => re.test(t)), { ms: 3000, step: 10 });
  try { await f({ ann, leg, ag, net, heard, reach, told }); } finally { clearInterval(tick); }
}
const shoulder = { who: "Ann", point: "shoulder_l" };
const NO = "⟨Ann⟩ isn't taking touch right now. Touch is opt-in here. Opt in with `consent {touch: true}`.";
const yes = (r: any) => r.ok && r.relayed && r.holds && !/not confirmed/.test(r.text);
const no = (r: any) => !r.ok && !r.relayed && !r.holds;

await scene(async ({ ann, reach, ag }) => {
  const shut = await reach(); consent(ann, { touch: true }); const open = await reach();
  check("refused, they open up, reach again: a no in her words, then a yes", no(shut) && shut.text.includes(`not shown to anyone — ⟨Ann⟩'s consent refused it (class touch): ${NO}`) && !/again/.test(shut.text) && yes(open), JSON.stringify([shut, open]));
  const tries = consent(ann, {}).attempts;
  check("...and one row in Ann's own list, however the reacher was answered", tries.length === 1 && tries[0].n === 1, JSON.stringify(tries));
});
await scene(async ({ ann, reach, told, ag, leg, heard }) => {
  const first = await reach(); consent(ann, { touch: true }); const held = await reach();
  consent(ann, { touch: false }); const heardNo = await told(/no longer shown/);
  check("a held hand whose yes becomes a no: the reacher hears it, and lets go", no(first) && yes(held) && !ag.reaches.size && !leg.lastPose.reach
    && heardNo === `your right hand toward ⟨Ann⟩'s shoulder_l is no longer shown (consent class touch): ${NO} It is withdrawn.` && heard.length === 1, JSON.stringify([held, heard]));
  const tries = consent(ann, {}).attempts;
  check("...and the closing itself is no try", tries.length === 1 && tries[0].n === 1, JSON.stringify(tries));
});
await scene(async ({ ann, reach, told, heard }) => {
  consent(ann, { touch: true }); await reach();
  consent(ann, { clear: true }); const cleared = await told(/let go/); const again = await reach();
  check("they let go of the hand: said so, and a hand offered again is shown", cleared === "your right hand toward ⟨Ann⟩'s shoulder_l is no longer shown: ⟨Ann⟩ let go of it. It is withdrawn." && heard.length === 1 && yes(again), JSON.stringify([heard, again]));
});
await scene(async ({ ann, reach, net, ag }) => {
  consent(ann, { touch: true }); await reach(); net.lag = 60;
  consent(ann, { clear: true }); const crossed = await reach();   // sent before the news of the clear arrives
  check("a reach that crosses their letting go is told so, not taken for a yes", no(crossed) && /⟨Ann⟩ let go of it/.test(crossed.text), JSON.stringify(crossed));
});
await scene(async ({ ann, reach, told, ag }) => {
  consent(ann, { touch: true }); range(2);
  try {
    const near = await reach();
    await tryUntil("Ann is 3 m off", () => { pose(ann, { p: [3, 0, 0], yaw: 0 }); w.commitRelayedPoses(["Ann", "me"]); w.regateReaches(); return !ag.reaches.size; }, { ms: 6000, step: 50 });
    const left = await told(/no longer shown/), far = await reach();
    check("out of this world's range: told how far, and never that it's their consent", yes(near) && /^your right hand toward ⟨Ann⟩'s shoulder_l is no longer shown: Ann is \d\.\d m away \(this world's range is 2 m\)/.test(left ?? "")
      && no(far) && /Ann is \d\.\d m away/.test(far.text) && !/consent/.test(far.text), JSON.stringify([near, left, far]));
  } finally { range(null); }
});
await scene(async ({ ann, reach, told, net, ag }) => {
  net.lag = 500; consent(ann, { touch: true });
  const open = await reach(), late = await told(/is shown now/);
  check("a yes that comes late: not confirmed first, then said", open.ok && /^not confirmed yet: /.test(open.text) && late === "your right hand toward ⟨Ann⟩'s shoulder_l is shown now", JSON.stringify([open, late]));
});
await scene(async ({ ann, reach, told, net, ag, leg }) => {
  net.lag = 500; const shut = await reach(), late = await told(/not shown/);
  check("a no that comes late: not confirmed first, then the no, and the hand is withdrawn", shut.ok && /^not confirmed yet: /.test(shut.text) && late?.includes(`was not shown to anyone (consent class touch): ${NO}`) && !ag.reaches.size, JSON.stringify([shut, late]));
});
await scene(async ({ ann, leg, reach, net, heard }) => {
  net.lag = 300; const first = reach(); await tryUntil("the relay has refused the first, and the no is on its way", () => leg.reachTold?.size, { ms: 3000, step: 5 });
  consent(ann, { touch: true }); const second = await reach();
  check("a late no to the last try isn't taken for the answer to this one", yes(second) && !heard.length, JSON.stringify([await first, second, heard]));
});
await scene(async ({ ann, reach, told }) => {
  consent(ann, { touch: true });
  const both = await Promise.all([reach(), reach({ who: "Ann", point: "shoulder_r" }, "leftHand")]);
  w.clients.delete(ann); w.regateReaches();
  check("they leave: each hand that was on them ends, and why", both.every(yes) && !!(await told(/left hand .* no longer shown: nobody called Ann is here/)) && !!(await told(/right hand .* no longer shown: nobody called Ann is here/)), JSON.stringify(both));
});
await scene(async ({ ann, leg, ag, reach, net }) => {
  let sent = 0; const send = leg.ws.send;   // a relay from before 2026-12: refuses for consent only, repeats no number, never says yes
  leg.ws.send = (d: string) => { const m = JSON.parse(d); m.messages = m.messages?.filter((x: any) => x.type !== "reach-shown").map(({ n, code, ...x }: any) => x); send(JSON.stringify(m)); setTimeout(() => { sent += m.messages?.length ?? 0; }, net.lag + 5); };
  const shut = await reach();
  check("an older relay's no is taken, in her words, and the hand is withdrawn", no(shut) && shut.text.includes(`⟨Ann⟩'s consent refused it (class touch): ${NO}`), JSON.stringify(shut));
  net.lag = 500; await reach(); net.lag = 0; ag.actorIds.set("Cy", person("Cy", [0.6, 0, 0.6]).actorId); ag.people.set("Cy", { id: "Cy", avatar: "", pose: { p: [0.6, 0, 0.6], yaw: 0 } });
  consent(w.clients.values().toArray().at(-1), { touch: true }); const cy = await reach({ who: "Cy", point: "shoulder_l" }); await tryUntil("Ann's late no has come", () => sent >= 2, { ms: 3000, step: 10 });
  check("...and one that comes late, after I've turned to somebody else, leaves that hand alone", cy.ok && ag.reaches.has("rightHand"), JSON.stringify(cy));
});
await scene(async ({ ann, reach, ag }) => {
  consent(ann, { touch: true }); const held = await reach(), e = ag.reaches.get("rightHand"), was = ag.reaching.tryOf(e).shown;
  ag.reaching.linkLost();
  check("a lost connection takes back what the relay said of a hand, and keeps the reach", yes(held) && was === true && ag.reaching.tryOf(e).shown === false && ag.reaches.has("rightHand"));
});
await scene(async ({ ann, reach, ag }) => {
  consent(ann, { touch: true });
  ag.reaching.refreshReachReading = async () => { consent(ann, { touch: false }); await tryUntil("her no arrives", () => !ag.reaches.size, { ms: 3000, step: 5 }); };
  const r = await reach();
  check("a no that comes while the reach is being measured: the reply is the no", no(r) && /isn't taking touch/.test(r.text), JSON.stringify(r));
});
await scene(async ({ ann, reach, ag }) => {
  consent(ann, { touch: true }); const said: string[] = []; ag.ping = (e: any) => said.push(e.text);
  ag.people.get("Ann").observedAt = Date.now(); ag.people.get("Ann").pose.reach = { leftHand: { t: { who: "me", point: "hand_r" }, reached: true } };
  let sees: any = { state: "ok", reached: true, gap: 0, bound: [] }; ag.reaching.solveReachEntry = () => sees;
  const HELD = "and you are holding hands (your right, their left)", read = async () => { ag.reaching.reachTick(); await tryUntil("the reading is over", () => !ag.reaching.reachReadingBusy, { ms: 3000, step: 5 }); return !!ag.reaches.get("rightHand")?.reached; };
  const r = await reach({ who: "Ann", point: "hand_l" }), first = said.splice(0).join();
  sees = { state: "err", err: "a clip that can't be read" }; const lost = await read(); sees = { state: "ok", reached: true, gap: 0, bound: [] }; const back = await read();
  check("the reply says we hold hands, and no event does, nor when a reading can't tell and the next can", r.text === `⟨Ann⟩ ${HELD}. reach {release: true} lets go.` && !first && !lost && back && !said.length, JSON.stringify([r.text, first, lost, back, said]));
  ag.reaching.linkLost();
  check("a lost connection ends it: my hand is down", !ag.reaches.size && ag.inbox.at(-1)?.text === "and you no longer reach for each other (your right, their left)", JSON.stringify(ag.inbox.at(-1)));
  sees.reached = false; const apart = await reach({ who: "Ann", point: "hand_l" }); sees.reached = true; await read(); await read();
  check("...and when my hand is the last to arrive, after the reply, I hear it as an event, once", /reach for each other/.test(apart.text) && String(said) === HELD, JSON.stringify([apart.text, said]));
  const { n } = ag.reaches.get("rightHand"), limbless = ag.reaching.answered({ type: "reach-refused", code: "shape", why: "your body has no limb called rightHand", limb: "rightHand", n });
  check("a body I changed into without that limb drops the reach, and I'm not told that I tried", limbless === null && !ag.reaches.size, limbless);
});
await scene(async ({ ann, reach, ag }) => {
  consent(ann, { touch: true }); ag.people.get("Ann").observedAt = Date.now(); ag.people.get("Ann").pose.reach = { leftHand: { t: { who: "me", point: "hand_r" }, reached: true } };
  ag.reaching.refreshReachReading = async () => { ag.reaching.reachReading = { meetings: [{ limb: "rightHand", state: "unknown", why: "a headset has it" }] }; };
  const r = await reach({ who: "Ann", point: "hand_l" });
  check("when nobody can tell how far apart the two hands are, the reply says so and why, and promises nothing", r.ok && /can't be told: a headset has it\. reach \{release: true\} lets go\.$/.test(r.text) && !/hear/.test(r.text), r.text);
  ag.clip = "ragdoll"; ag.reaching.reachTick(); const down = !ag.reaches.size, limp = await reach();
  check("a limp body lets go, and can't reach", down && !limp.ok && /limp/.test(limp.text) && !ag.reaches.size, limp.text);
});
await scene(async ({ ann, reach, ag }) => {
  // from claude to a cloud with mittens: the hold is over and said while I still have hands, and no limb I haven't got stays out
  const cloud = fs.readFileSync(new URL("../fixtures/dumb-cloud.glb", import.meta.url)), http = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (q) => (q.url.endsWith("/cloud.glb") ? new Response(cloud) : new Response("", { status: 404 })) });
  try {
    ag.url = `ws://127.0.0.1:${http.port}/ws`; await bodyTagsFor(ag.httpBase, "cloud.glb");
    consent(ann, { touch: true }); ag.people.get("Ann").observedAt = Date.now(); ag.people.get("Ann").pose.reach = { leftHand: { t: { who: "me", point: "hand_r" }, reached: true } };
    ag.reaching.solveReachEntry = () => ({ state: "ok", reached: true, gap: 0, bound: [] });
    await reach({ who: "Ann", point: "hand_l" }); await reach(shoulder, "leftHand"); const held = [...ag.reaches.keys()].sort().join();
    ag.setAvatar("cloud.glb"); const said = ag.inbox.at(-1)?.text, kept = ag.releaseReach("leftHand");
    check("changing into a body without hands: the hold's end is said, and the other hand can still be let go", held === "leftHand,rightHand" && said === "and you no longer reach for each other (your right, their left)" && !ag.reaches.size && kept.ok && /left hand released/.test(kept.text), JSON.stringify([held, said, kept, [...ag.reaches.keys()]]));
    ag.avatar = "other.glb"; ag.reaches.set("leftHand", { t: { p: [0, 1, 0] } }); ag.reaches.set("mitten_l", { t: { p: [0, 1, 0] } }); ag.ws.send = () => {}; ag.setAvatar("cloud.glb");
    await tryUntil("the hand is gone", () => !ag.reaches.has("leftHand"), { ms: 1500, step: 5 }).catch(() => {});
    check("...and by itself a limb the new body lacks lets go, and one it has stays out", [...ag.reaches.keys()].join() === "mitten_l", [...ag.reaches.keys()].join());
    const mitten = ag.releaseReach("mitten_l"); check("...and what is out can be let go by its name before my body has loaded here", mitten.ok && !ag.reaches.size, mitten.text);
  } finally { http.stop(true); }
});
fs.rmSync(root, { recursive: true, force: true });
console.log(tally.failed ? `${tally.failed} failed` : "all passed");
process.exit(tally.failed ? 1 : 0);
