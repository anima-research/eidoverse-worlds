// Posing someone else, and letting them go, on the OTHER body's path and from
// each seat a request can come from: an agent's tools, and the browser
// console's verbs (client/lib/debug/pose-commands.js, EW.pose, EW.clearPose and
// EW.animate), here sending through an agent's socket instead of the
// browser's. (An agent's pose is anim {joints, target}, its release anim {stop: true, target}.) The receiver is a headless body; a browser receiver
// (client/lib/player/local-body.js) needs a browser. Also: a body knocked over while
// kneeling falls from its kneel.
// Run: bun test/mcpl/other-body-pose-test.ts
process.env.WORLD_TOKEN = "";
process.env.AGENT_BODY_ENGINE = "verlet";
const { WorldAgent } = await import("../../mcpl/agent.ts");
const { handleTool } = await import("../../mcpl/tools.ts");
const { puppetPose } = await import("../../shared/humanoid.js");
const { poseCommands } = await import("../../client/lib/debug/pose-commands.js");
const { scratchSequencer, mkCheck } = await import("../harness/harness.ts");
const { tryUntil, pause } = await import("../gate/wait.ts");
const { fixture } = await import("../fixtures/body-fixture.ts");
const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
const { tmpdir } = await import("node:os");
const { join } = await import("node:path");
const { check, tally } = mkCheck();

const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
check("a null pose for someone else is a release, the request anim {stop} sends", eq(puppetPose(null), { pose: {} }));
check("named bones merge over what they hold", eq(puppetPose({ head: [0, 0, 0, 1] }), { pose: { head: [0, 0, 0, 1] }, merge: true }));
check("replace sends the whole pose, and a replace with nothing left is a release",
  eq(puppetPose({ head: [0, 0, 0, 1], neck: null }, true), { pose: { head: [0, 0, 0, 1] } }) && eq(puppetPose({ neck: null }, true), { pose: {} }));

// The console's verbs on the caller's own body, and what they refuse.
{
  const sent: any[] = [], played: any[] = [], state: any = { pose: null };
  const EW = poseCommands({ state, sendPuppet: (t: string, r: unknown) => { sent.push([t, r]); }, play: (a: unknown) => { played.push(a); } });
  const arm = { leftUpperArm: [0, 0, 0.3, Math.sqrt(0.91)] };
  EW.pose(arm);
  check("EW.pose poses the caller", eq(state.pose, arm) && !sent.length);
  check("EW.pose() with nothing named changes nothing and sends nothing", eq(EW.pose(), arm) && eq(state.pose, arm) && !sent.length);
  check("...nor with a target: nothing named is no release of theirs", EW.pose(undefined, "someone") === undefined && !sent.length);
  EW.pose(null);
  check("EW.pose(null) releases the caller's pose", state.pose === null && !sent.length);
  EW.pose(arm); EW.clearPose();
  check("EW.clearPose() releases the caller's pose", state.pose === null && !sent.length);
  const threw = (f: () => unknown) => { try { f(); return false; } catch (e) { return e instanceof TypeError; } };
  EW.pose(arm);
  // Every way a call meant for someone else could land on the caller throws,
  // and the caller keeps its pose.
  const refused: Array<[string, () => unknown]> = [
    ["a misspelled option", () => EW.pose(null, { taget: "someone" })],
    ["options of another kind", () => EW.pose(arm, 7 as any)],
    ["options as a list", () => EW.animate({ dur: 1, tracks: {} }, ["x"] as any)],
    ["options passed as undefined", () => EW.pose(null, undefined)],
    ["options passed as null", () => EW.animate({ dur: 1, tracks: {} }, null as any)],
    ["an empty name", () => EW.pose(null, "")],
    ["an empty target", () => EW.pose(null, { target: "" })],
    ["a target given as undefined", () => EW.pose(null, { target: undefined })],
    ["a target that isn't a name", () => EW.pose(arm, { target: 7 as any })],
    ["replace that isn't true or false", () => EW.pose(arm, { replace: "yes" as any })],
    ["a name where the bones go", () => EW.pose("someone" as any)],
    ["a list where the bones go", () => EW.pose([[0, 0, 0, 1]] as any)],
    ["a target among the bones", () => EW.pose({ ...arm, target: "someone" } as any)],
    ["a target inside the animation", () => EW.animate({ dur: 1, tracks: {}, target: "someone" } as any)],
    ["clearPose with options", () => EW.clearPose({ target: "someone" } as any)],
    ["clearPose with undefined", () => EW.clearPose(undefined as any)],
    ["clearPose with null", () => EW.clearPose(null as any)],
    ["clearPose with an empty name", () => EW.clearPose("")],
    ["an argument after the options", () => EW.pose(null, { replace: true }, "someone" as any)],
    ["a function where the options go", () => EW.pose(arm, (() => "someone") as any)],
    ["clearPose with an argument after the name", () => (EW.clearPose as any)("someone", "else")],
    ["a name where the animation goes", () => EW.animate("someone" as any)],
    ["a list where the animation goes", () => EW.animate([{ dur: 1, tracks: {} }] as any)],
    ["an animation's replace that isn't true or false", () => EW.animate({ dur: 1, tracks: {}, replace: "yes" } as any)],
  ];
  const slipped = refused.filter(([, f]) => !threw(f)).map(([what]) => what);
  check("every call that could land on the caller by mistake throws instead", !slipped.length && eq(state.pose, arm) && !sent.length && !played.length,
    slipped.length ? `didn't throw: ${slipped.join(", ")}` : "");
  EW.pose({ head: [0, 0, 0, 1] }, { replace: undefined });
  check("a replace left undefined is no replace", eq(state.pose, { ...arm, head: [0, 0, 0, 1] }) && !sent.length);
  EW.pose({ head: null });
  check("EW.pose({}, name) merges nothing over theirs, so it sends nothing", EW.pose({}, "someone") === undefined && !sent.length);
  EW.animate({ dur: 1, tracks: {} });
  check("EW.animate plays on the caller, merging over its pose", played.length === 1 && played[0].replace === false && eq(state.pose, arm) && !sent.length);
  EW.animate({ dur: 1, tracks: {} }, { replace: true });
  check("...and a replacing animation ends the caller's pose first", played.length === 2 && played[1].replace === true && state.pose === null && !sent.length);
}

// A pose the browser holds is checked as the agent's pose tool checks it, and what it couldn't read is said.
{
  const state: any = { pose: null }, warned: string[] = [];
  const EW = poseCommands({ state, sendPuppet: () => {}, play: () => {} });
  const warn = console.warn;
  console.warn = (...a: unknown[]) => { warned.push(a.join(" ")); };
  try {
    EW.pose({ spien: [0, 0, 0, 1] });
    check("EW.pose warns about a bone it can't read", warned.length === 1 && /spien/.test(warned[0]) && /spine/.test(warned[0]), JSON.stringify(warned));
    // the console has no rig, so the check is of humanoid names only: the pose is held as written, and the warning says so
    check("...says it held the pose as written and checked humanoid names only, not that it dropped anything",
      /^EW\.pose: your pose is held exactly as you wrote it\b/.test(warned[0] ?? "") && /humanoid/.test(warned[0] ?? ""), JSON.stringify(warned));
    EW.pose({ Tail: [0, 0, 0.38, 0.92], Ear_L: [0, 0, 0, 1] }, { replace: true });
    check("...and a short custom bone near a humanoid name (Tail, Ear_L) is still held, for a rig that has it", eq(Object.keys(state.pose ?? {}).sort(), ["Ear_L", "Tail"]), JSON.stringify(state.pose));
    warned.length = 0;
    EW.pose({ head: [0, 0, 0, 1] }, { replace: true });
    check("...and says nothing about a clean one", !warned.length, JSON.stringify(warned));
    for (let i = 0; i < 60; i++) EW.pose({ L_Wing_Upper: [0, 0, 0.38, 0.92] });   // a script posing wings every frame
    check("...nor about a custom bone no humanoid name is near (L_Wing_Upper)", !warned.length && "L_Wing_Upper" in state.pose, JSON.stringify(warned));
    for (let i = 0; i < 60; i++) EW.pose({ leftUperArm: [0, 0, 0.38, 0.92] });   // a script posing every frame, one typo
    check("...and says each distinct thing once, not once per call", warned.length === 1 && /leftUperArm/.test(warned[0]) && /leftUpperArm/.test(warned[0]), `${warned.length} warnings`);
    warned.length = 0;
    EW.pose({ leftElbow: [0, 0, 0, 1] });
    check("...and an alias is held as written, with the VRM name it means", warned.length === 1 && /leftElbow \(did you mean leftLowerArm\?/.test(warned[0]) && "leftElbow" in state.pose, JSON.stringify(warned));
    // (bot #391 20) undefined is a release, as mergePose reads it: no "must be a quaternion" warning for it
    warned.length = 0;
    EW.pose({ head: [0, 0, 0, 1] }); EW.pose({ head: undefined });
    check("...and a bone set to undefined is a release, said as nothing wrong", !warned.length && !(state.pose && "head" in state.pose), JSON.stringify({ warned, pose: state.pose }));
    // (bot #391 21) the console holds each written name on its own (the avatar never folds an alias onto its VRM bone), so
    // an alias beside its VRM name is the alias's own note, not "one bone, one value"
    warned.length = 0;
    poseCommands({ state: { pose: null }, sendPuppet: () => {}, play: () => {} }).pose({ leftLowerArm: [0, 0, 0, 1], leftElbow: [0, 0, 0, 1] });   // a fresh console: the alias's note above was said once already
    check("...and an alias beside its VRM name is told as an alias, not as a clash", warned.length === 1 && /leftElbow \(did you mean leftLowerArm\?/.test(warned[0]) && !/one bone, one value/.test(warned[0]), JSON.stringify(warned));
    // (bot 3 of cad74b399's review) a pose for someone else is checked the same way before it is sent
    warned.length = 0; const toBob: unknown[] = [];
    poseCommands({ state: { pose: null }, sendPuppet: (t: string, r: unknown) => { toBob.push([t, r]); }, play: () => {} }).pose({ spien: [0, 0, 0, 1] }, "Bob");
    check("...and a pose sent to someone else warns about the same typo, and says it reaches them only if they are here",
      toBob.length === 1 && warned.length === 1 && /^EW\.pose: your pose for Bob is sent exactly as you wrote it\. It reaches Bob only if they are here\./.test(warned[0]) && /spien/.test(warned[0]) && /spine/.test(warned[0]) && /Bob's own avatar/.test(warned[0]), JSON.stringify({ warned, sent: toBob.length }));
  } finally { console.warn = warn; }
}

// Replace with no bones named makes the whole pose nothing, a release, as
// replace with nothing left does; and replace may ride in an animation.
{
  const sent: any[] = [], played: any[] = [], state: any = { pose: { head: [0, 0, 0, 1] } };
  const EW = poseCommands({ state, sendPuppet: (t: string, r: unknown) => { sent.push([t, r]); }, play: (a: unknown) => { played.push(a); } });
  EW.pose(undefined, { replace: true });
  check("EW.pose(undefined, {replace: true}) releases the caller's pose", state.pose === null && !sent.length, JSON.stringify(state.pose));
  EW.pose(undefined, { replace: true, target: "someone" });
  check("...and with a target, sends that body the release", eq(sent, [["someone", { pose: {} }]]), JSON.stringify(sent));
  sent.length = 0;
  state.pose = { head: [0, 0, 0, 1] };
  EW.pose({}, { replace: true });
  check("EW.pose({}, {replace: true}) releases the caller's pose too", state.pose === null && !sent.length, JSON.stringify(state.pose));
  EW.pose({}, { replace: true, target: "someone" });
  check("...and with a target, sends that body the release as well", eq(sent, [["someone", { pose: {} }]]), JSON.stringify(sent));
  sent.length = 0;
  state.pose = { head: [0, 0, 0, 1] };
  EW.animate({ dur: 1, tracks: {}, replace: true });
  check("EW.animate takes replace from the animation too, ending the caller's pose first",
    played.length === 1 && played[0].replace === true && state.pose === null && !sent.length, JSON.stringify(played));
  EW.animate({ dur: 1, tracks: {}, replace: true }, "someone");
  check("...and carries it to a target", eq(sent, [["someone", { anim: { dur: 1, tracks: {}, replace: true } }]]) && played.length === 1, JSON.stringify(sent));
}

const lib = mkdtempSync(join(tmpdir(), "other-body-library-"));
mkdirSync(join(lib, "fixtures"));
writeFileSync(join(lib, "fixtures/body.vrm"), fixture());
const h = await scratchSequencer("other-body-pose", { portFrom: 9380, serverEnv: { EIDOVERSE_DIR: lib, SKIP_OPT_SWEEP: "1" }, worlds: ["puppet-test"] });
const agents: any[] = [];
async function agent(name: string) {
  const a: any = new WorldAgent({ name, avatar: "fixtures/body.vrm", world: "puppet-test", url: h.BASE.replace("http", "ws") + "/ws" });
  agents.push(a); await a.connect();
  // the server checks a pose against the body's touch gate and a knock-over against its move gate: each body here opens both
  const r = await a.request("consent", { move: true, touch: true });
  if (!r?.ok) throw new Error(`${name}: consent {move, touch} refused: ${JSON.stringify(r)}`);
  return a;
}
const holds = async (fn: () => boolean, ms = 4000) => !!(await tryUntil("the condition", fn, { ms, step: 20 }));
const tool = (a: any, name: string, args: any) => handleTool({ agent: a, canPush: () => false, heldActivity: [], cursor: { caughtUpTo: null } }, name, args);
try {
  const poser = await agent("poser"), held = await agent("held");
  const heard: string[] = [];
  // being posed is the poser's act on this body, never the poser's speech
  held.onEvent = (e: any) => { if (e.who === poser.name) heard.push(`${e.kind}: ${e.text}`); };
  const arm = { leftUpperArm: [0, 0, 0.3, Math.sqrt(0.91)] };

  // The tools' seat.
  // the server tells a request to pose someone from its own track of where both bodies are: wait for each to see the other
  const seen = await holds(() => !!poser.people.get(held.name)?.pose && !!held.people.get(poser.name)?.pose, 10_000);
  check("setup: the two bodies see each other", seen);
  await tool(poser, "anim", { joints: arm, target: held.name });
  check("an agent's pose reaches another body", await holds(() => eq(held.heldPose, arm)), JSON.stringify(held.heldPose));
  check("...and that body hears it was posed", await holds(() => heard.includes("act: posed you")), heard.join(" | "));
  check("...as an act in its inbox, from the poser", held.inbox.some((i: any) => i.kind === "act" && i.who === poser.name && i.text === "posed you"),
    JSON.stringify(held.inbox.slice(-3)));
  heard.length = 0;
  await tool(poser, "anim", { stop: true, target: held.name });
  check("anim {stop} with a target lets that body go", await holds(() => held.heldPose == null), JSON.stringify(held.heldPose));
  check("...and it hears a release, not a pose", await holds(() => heard.includes("act: released your pose")) && !heard.includes("act: posed you"), heard.join(" | "));

  // The console's seat: its own verbs, sending what they build through a socket.
  const own: any = { pose: null };
  const EW = poseCommands({ state: own, sendPuppet: (t: string, r: any) => poser.puppet(t, r), play: () => {} });
  heard.length = 0;
  EW.pose(arm, held.name);
  check("EW.pose with a name alone poses that body, not the caller", await holds(() => eq(held.heldPose, arm)) && own.pose === null, JSON.stringify(held.heldPose));
  EW.pose(null, { target: held.name });
  check("EW.pose(null, {target}) lets that body go", await holds(() => held.heldPose == null) && own.pose === null, JSON.stringify(held.heldPose));
  check("...and it hears a release", await holds(() => heard.includes("act: released your pose")), heard.join(" | "));
  EW.pose(arm, { target: held.name });
  const posedAgain = await holds(() => eq(held.heldPose, arm));
  const head = [0, 0.2, 0, Math.sqrt(0.96)], spine = [0.1, 0, 0, Math.sqrt(0.99)];
  EW.pose({ head }, held.name);
  check("EW.pose by name merges over what that body holds", posedAgain && await holds(() => eq(held.heldPose, { ...arm, head })), JSON.stringify(held.heldPose));
  EW.pose({ head: undefined }, held.name);
  check("...an undefined bone releases it there, as it would on the caller", await holds(() => eq(held.heldPose, arm)), JSON.stringify(held.heldPose));
  EW.pose({ spine }, { target: held.name, replace: true });
  check("...and replace makes the named bones its whole pose", await holds(() => eq(held.heldPose, { spine })), JSON.stringify(held.heldPose));
  EW.clearPose(held.name);
  check("EW.clearPose(name) lets that body go", await holds(() => held.heldPose == null), JSON.stringify(held.heldPose));
  heard.length = 0;
  EW.animate({ dur: 1, tracks: { head: [{ t: 0, q: [0, 0, 0, 1] }] } }, held.name);
  check("EW.animate with a name alone animates that body, and it hears so", await holds(() => heard.includes("act: posed you with an animation")), heard.join(" | "));

  // A request that carries nothing (an old console sent `pose: null` and
  // nothing else): the body keeps its pose and isn't told it was posed.
  await tool(poser, "anim", { joints: arm, target: held.name });
  const ready = await holds(() => eq(held.heldPose, arm));
  heard.length = 0;
  poser.puppet(held.name, { pose: null as any });
  await tool(poser, "anim", { joints: { head: [0, 0, 0, 1] }, target: held.name });   // a marker that the empty request was handled first
  const marked = await holds(() => !!held.heldPose?.head);
  check("a request that carries nothing changes nothing and says nothing",
    ready && marked && eq(held.heldPose, { ...arm, head: [0, 0, 0, 1] }) && eq(heard, ["act: posed you"]), heard.join(" | "));
  heard.length = 0;
  poser.puppet(held.name, { pose: {}, anim: { dur: 1, tracks: { head: [{ t: 0, q: [0, 0, 0, 1] }] } } });
  check("a release with an animation is told as both", await holds(() => heard.includes("act: released your pose, with an animation")), heard.join(" | "));
  // a replacing animation ends a held pose too, and the body is told so
  await tool(poser, "anim", { joints: arm, target: held.name });
  const posedFirst = await holds(() => eq(held.heldPose, arm));
  heard.length = 0;
  EW.animate({ dur: 1, tracks: { head: [{ t: 0, q: [0, 0, 0, 1] }] } }, { target: held.name, replace: true });
  check("a replacing animation that ends a held pose is told as a release", posedFirst
    && await holds(() => heard.includes("act: released your pose, with an animation")) && held.heldPose == null, heard.join(" | "));

  // Saying no to someone lets go of what they put on this body at once, every way there is to say it, for whoever looks
  // too; what this body set itself stays. (A browser body: client-check A1b.)
  const her = held.actorIds.get(poser.name), onScreen = () => poser.people.get(held.name)?.pose?.pose ?? null;
  for (const [how, no, yes] of [
    ["closing the touch gate", { touch: false }, { touch: true }],
    ["blocking them", { block: her }, { unlist: her }],
    ["taking them off the allow list", { unlist: her }, { touch: true }],
    ["hiding them", null, null],
  ] as const) {
    if (how.startsWith("taking")) { await held.request("consent", { allow: her }); await held.request("consent", { touch: false }); }
    await tool(held, "anim", { joints: { head }, replace: true });
    await tool(poser, "anim", { joints: arm, target: held.name });
    const both = await holds(() => eq(held.heldPose, { head, ...arm }) && eq(Object.keys(onScreen() ?? {}), ["head", "leftUpperArm"]));
    await held.request("consent", { space: 0.5 });   // a consent change that says no to nobody
    const kept = eq(held.heldPose, { head, ...arm });
    if (no) await held.request("consent", no); else held.setHidden(her!, "hide", true, poser.name);
    check(`${how}: the pose they put on this body is gone with the answer, and its own stays`, both && kept && !!her && eq(held.heldPose, { head }), JSON.stringify({ both, kept, now: held.heldPose }));
    check("...and everyone else sees it go", await holds(() => eq(Object.keys(onScreen() ?? {}), ["head"])), JSON.stringify(onScreen()));
    if (!yes) held.setHidden(her!, "hide", false, poser.name);
    await held.request("consent", yes ?? { space: 0.5 });   // answered, so the server has it before anything the poser sends next
  }
  held.setPose(null);
  { const sent: any[] = [], ws = held.ws, send = ws.send.bind(ws); ws.send = (d: string) => { const m = JSON.parse(d); if (m.type === "anim") sent.push(m); return send(d); };
    EW.animate({ dur: 1, loop: true, tracks: { head: [{ t: 0, q: [0, 0, 0, 1] }] } } as any, held.name);
    const on = await holds(() => sent.length === 1);
    await held.request("consent", { block: her });
    check("...a looping animation they put on it stops too", on && sent.at(-1)?.stop === true, JSON.stringify(sent));
    ws.send = send; await held.request("consent", { unlist: her }); }

  // Knocked over while kneeling: the fall starts from the kneel, as a
  // browser's does (its sim starts from the bones it draws). The ragdoll's
  // rest snapshot is taken with the root where the fall starts.
  const kneeler = await agent("kneeler");
  check("setup: the kneeler and the poser see each other", await holds(() => !!poser.people.get(kneeler.name)?.pose && !!kneeler.people.get(poser.name)?.pose, 10_000));
  const knock = async () => {
    const before = kneeler.body?.rd;
    poser.puppet(kneeler.name, { ragdoll: true });
    return (await holds(() => !!kneeler.body?.rd && kneeler.body.rd !== before, 15_000)) ? kneeler.body.rd.rest?.hips?.y : NaN;
  };
  const standing = await knock();
  kneeler.setPose(null);   // standing up ends the slump
  kneeler.setPose({ hips: { t: [0, -0.3, 0] } });
  const kneeling = await knock();
  check("a body knocked over is told so as the knocker's act, in its inbox",
    kneeler.inbox.some((i: any) => i.kind === "act" && i.who === poser.name && i.text === "knocks you over"), JSON.stringify(kneeler.inbox.slice(-3)));
  { const n = kneeler.inbox.length; kneeler.bodyInbox([{ type: "body", kind: "shove", from: poser.name, spec: { lean: [1, 0, 0] } }]);
    const got = kneeler.inbox.slice(n).find((i: any) => i.kind === "act");
    check("a shove the authority delivers reads as the shover's act once, `* who knocks you over` (not the name twice)", got?.who === poser.name && got?.text === "knocks you over", JSON.stringify(got)); }
  check("a body knocked over while kneeling falls from its kneel", Math.abs(kneeling - standing + 0.3) < 1e-6,
    `rest hips y: standing ${standing}, kneeling ${kneeling}`);
  // What each fall starts from, as begin() is handed it.
  const begun: any[] = [], body = kneeler.body, begin = body.begin.bind(body);
  body.begin = (o: any) => { begun.push(structuredClone(o)); return begin(o); };
  kneeler.setPose(null);
  // A pose no one authored, as a fall's own frames are.
  const slumped = { spine: [0.3, 0, 0, Math.sqrt(0.91)], leftUpperArm: [0, 0, 0.5, Math.sqrt(0.75)] };
  kneeler.heldPose = slumped; kneeler.heldPoseAuthored = false;
  const again = await knock();
  check("a body knocked over falls from the pose it was drawn in, whoever authored it",
    Number.isFinite(again) && eq(begun.at(-1)?.pose, slumped), JSON.stringify(begun.at(-1)?.pose)?.slice(0, 120));
  // While the fall waits on its skeleton and ground (tumble's waits always
  // yield, so what is done right after the blow lands before begin): a pose
  // given then is the one it starts from, a release lets it start standing,
  // and a second blow starts it from the slump the first one put up, which
  // is what the body was drawn in by then.
  const waited = async (during: () => void) => {
    const before = kneeler.body?.rd, count = begun.length;
    kneeler.knockDown(poser.name, null, "(knocked over)");
    during();
    await holds(() => kneeler.body?.rd && kneeler.body.rd !== before, 15_000);
    return { pose: begun.at(-1)?.pose, begins: begun.length - count };
  };
  kneeler.setPose(null);
  const given = { hips: { t: [0, -0.2, 0] }, head: [0, 0.2, 0, Math.sqrt(0.96)] };
  const g = await waited(() => kneeler.setPose(given));
  check("...and from a pose given while the fall waited to start", eq(g.pose, given), JSON.stringify(g.pose)?.slice(0, 120));
  kneeler.setPose(null);
  kneeler.setPose({ hips: { t: [0, -0.3, 0] } });
  const r = await waited(() => { kneeler.heldPose = null; kneeler.heldPoseAuthored = false; });   // what a release does (the puppet handler)
  check("...from standing when its pose was released while it waited", r.pose === null, JSON.stringify(r.pose)?.slice(0, 120));
  kneeler.setPose(null);
  let slump: unknown;
  const twice = await waited(() => { slump = structuredClone(kneeler.heldPose); kneeler.knockDown(poser.name, null, "(knocked over)"); });
  check("...and once, from the first blow's slump, when a second blow lands while it waits", twice.begins === 1 && !!slump && eq(twice.pose, slump),
    `${twice.begins} begin(s), ${JSON.stringify(twice.pose)?.slice(0, 80)}`);
  kneeler.setPose(null);
  // standing on something above the terrain: a plinth half a metre up, a collider the feet stand on, so no tick lowers
  // the body toward the terrain while the blow is on its way (a bare y of 0.5 over nothing falls)
  // control: with nothing under it, a raised body falls (the ticks run), so "stands on the plinth" below can tell
  kneeler.pos.y = 0.5;
  check("control: on nothing, a body raised to y 0.5 falls", !!await tryUntil("with nothing under it, a raised body falls (the ticks run)", () => kneeler.pos.y < 0.45, { ms: 2000 }), String(kneeler.pos.y));
  const { boxMesh } = await import("../fixtures/two-storey-fixture.ts");
  const { registerMeshSupport, removeSupport } = await import("../../mcpl/physics.ts");
  const { x: kx, z: kz } = kneeler.pos;
  const { pos: bp, idx: bi } = boxMesh([[kx - 1, 0, kz - 1, kx + 1, 0.5, kz + 1]]);
  const plinth = `${kneeler.world}/plinth`;
  check("setup: the plinth is a collider", await registerMeshSupport("other-body-pose-test", plinth, { positions: new Float32Array(bp), indices: new Uint32Array(bi) }, { position: [0, 0, 0], yaw: 0, scale: 1 }));
  kneeler.pos.y = 0.5;
  await pause("a few of the body's ticks: on nothing, it would be falling by now", 300);
  check("setup: the kneeler stands on the plinth", Math.abs(kneeler.pos.y - 0.5) < 1e-6, String(kneeler.pos.y));
  const raised = await knock();
  await removeSupport("other-body-pose-test", plinth);
  check("...and from the height it stood at, not the terrain under it",
    begun.at(-1)?.rootY === 0.5 && Math.abs(raised - standing - 0.5) < 1e-6, `rootY ${begun.at(-1)?.rootY}, rest hips y ${raised}`);
} catch (e) {
  process.exitCode = 1;
  throw e;
} finally {
  for (const a of agents) a.close();
  await h.cleanup(tally.failed || process.exitCode ? 1 : 0);
  rmSync(lib, { recursive: true, force: true });
}
console.log(`${tally.passed} passed, ${tally.failed} failed`);
process.exit(tally.failed ? 1 : 0);
