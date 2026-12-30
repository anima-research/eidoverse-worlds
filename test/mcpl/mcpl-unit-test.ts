// bun test/mcpl/mcpl-unit-test.ts — door tools' own logic against a stand-in body (no world): anim's held frame, a ragdoll
// asked of someone else, move's fallback after a stopped walk
import { handleTool } from "../../mcpl/tools.ts";
import { WorldAgent } from "../../mcpl/agent.ts";
import { REDACTED } from "../../shared/protocol/fold.js";
let fails = 0;
const ok = (c: boolean, what: string, got?: unknown) => { if (!c) { fails++; console.log(`  FAIL ${what}`, got ?? ""); } else console.log(`  ok   ${what}`); };

// a hold between two keys holds each bone's key at or before it, and the reply says that's what it holds
{ const ag: any = { anims: [], setPose: () => {}, animBegan: () => {}, animEnded: () => {} };
  const out: any = await handleTool({ agent: ag } as any, "anim", { tracks: { hips: [{ t: 0, q: [0, 0, 0, 1] }, { t: 1, q: [0, Math.SQRT1_2, 0, Math.SQRT1_2] }] }, mode: "hold", at: 0.5 });
  ok(!out.isError && /each bone's key at or before 0\.5 s \(else its first\), not a blend between keys/.test(out.content[0].text), "a held frame between keys says it holds the key at or before it", out.content[0].text); }

// a ragdoll asked of someone else leaves your own anims playing, whether they say yes or no
for (const refused of [true, false]) {
  const ended: string[] = []; let asked: unknown = null;
  const ag: any = { name: "me", lastRefusal: null as any, animEnded: (why: string) => ended.push(why), knockDown: () => ended.push("(fell)"),
    puppet: (to: string, p: unknown) => { asked = { to, p }; if (refused) setTimeout(() => { ag.lastRefusal = { ts: Date.now(), text: "u-other said no" }; }, 0); } };
  const out: any = await handleTool({ agent: ag } as any, "anim", { ragdoll: true, target: "u-other" });
  ok(JSON.stringify(asked) === JSON.stringify({ to: "u-other", p: { ragdoll: true } }) && ended.length === 0 && !!out.isError === refused,
    `anim {ragdoll, target} ${refused ? "refused" : "passed on"}: your own anims go on`, { ended, out });
}
{ const ended: string[] = [];
  const ag: any = { name: "me", animEnded: (why: string) => ended.push(why), knockDown: () => ended.push("(fell)") };
  await handleTool({ agent: ag } as any, "anim", { ragdoll: true });
  ok(ended[0] === "knocked over", "anim {ragdoll} on yourself ends your anims: you fell", ended); }

// a walk stopped while it waited for geometry ends move's tries; the fallback beside what holds the
// thing up would start the walk that was just stopped. A route refused still tries it (the control)
for (const why of ["superseded by a newer walk or a stop", "no route: the way there is sealed"]) {
  const walks: number[][] = [];
  const ag: any = { pos: { x: 0, z: 0 }, myOccupancy: null,
    destination: () => ({ x: 1, z: 1, y: 1, label: "cup", orBeside: { x: 2, z: 2, y: 0, label: "cup" } }),
    walkTo: async (x: number, z: number, _r: boolean, _t: number, _tol: number, _y: unknown, _n: unknown, receipt: any) => { walks.push([x, z]); receipt.refusal = why; return false; } };
  const out: any = await handleTool({ agent: ag } as any, "move", { to: "cup" });
  const stopped = why.startsWith("superseded");
  ok(walks.length === (stopped ? 1 : 2) && out.isError && out.content[0].text.includes(why),
    stopped ? "a stopped walk isn't tried again beside what holds it up, and says it was stopped" : "a refused route is tried again beside what holds it up", { walks, text: out.content[0].text });
}

// house 6340433633: each attempt answered on its own (the rows above answered every one with one refusal): the first
// route refused, then the walk stopped during the fallback beside what holds it up: the tries end there (not the next
// spot beside), and the stop is what's said, not the first refusal
{ const walks: number[][] = []; const answers = ["no route: the way there is sealed", "superseded by a newer walk or a stop", "no route: never asked"];
  const ag: any = { pos: { x: 0, z: 0 }, myOccupancy: null,
    destination: () => ({ x: 1, z: 1, y: 1, label: "cup", orBeside: { x: 2, z: 2, y: 0, label: "cup", orBeside: { x: 3, z: 3, y: 0, label: "cup" } } }),
    walkTo: async (x: number, z: number, _r: boolean, _t: number, _tol: number, _y: unknown, _n: unknown, receipt: any) => { receipt.refusal = answers[walks.length]; walks.push([x, z]); return false; } };
  const out: any = await handleTool({ agent: ag } as any, "move", { to: "cup" });
  ok(walks.length === 2 && out.isError && out.content[0].text.includes("superseded") && !out.content[0].text.includes("sealed"),
    "a walk stopped during the fallback ends the tries, and the stop is what's said", { walks, text: out.content[0].text }); }

// act's say {to} and body {to} name a person, so a thing sharing their name isn't sent in their place
{ const sent: any[] = [];
  const ag: any = { thingRef: (v: string) => v === "Mira" ? { id: "lamp-7f3a" } : {}, request: async (verb: string, args: any) => { sent.push([verb, args]); return { ok: true }; } };
  await handleTool({ agent: ag } as any, "act", { verb: "say", args: { text: "hi", to: "Mira" } });
  await handleTool({ agent: ag } as any, "act", { verb: "body", args: { to: "Mira", kind: "pose" } });
  await handleTool({ agent: ag } as any, "act", { verb: "delete", args: { id: "Mira" } });
  ok(sent[0][1].to === "Mira" && sent[1][1].to === "Mira", "act say {to} and body {to} keep the person's name", sent);
  ok(sent[2][1].id === "lamp-7f3a", "act delete {id} still resolves a thing's label (the control)", sent);
  await handleTool({ agent: ag } as any, "act", { verb: "batch", args: { requests: [{ verb: "set", args: { id: "Mira", component: "label", value: "x" } }, { verb: "say", args: { text: "hi", to: "Mira" } }] } });
  ok(sent[3]?.[1]?.requests?.[0]?.args?.id === "lamp-7f3a" && sent[3][1].requests[1].args.to === "Mira", "act batch resolves each request's thing names as act does, a person's name kept", sent[3]);
  await handleTool({ agent: ag } as any, "act", { verb: "put", args: { id: "k", to: "Mira" } });
  await handleTool({ agent: ag } as any, "act", { verb: "batch", args: { requests: [{ verb: "put", args: { id: "k", to: "Mira" } }, { verb: "say", args: { text: "hi", to: "Mira" } }] } });
  ok(sent[4]?.[1]?.to === "lamp-7f3a" && sent[5]?.[1]?.requests?.[0]?.args?.to === "lamp-7f3a" && sent[5][1].requests[1].args.to === "Mira", "put's to is a thing (its socket's host), alone or in a batch; a say's to beside it stays a person", sent.slice(4)); }

// anim {bodyMode} beside stop or ragdoll runs them too, after declaring the mode
{ const calls: string[] = [];
  const ag: any = { anims: [{ name: "dance", kind: "clip" }], clip: "dance", myOccupancy: null, target: null, heldPose: null,
    restClip: () => "sit", bodyModeNow: () => ag.bodyMode, stopAnims: async (w: unknown) => { calls.push(`stop:${w}:${ag.bodyMode}`); ag.anims = []; return ["dance"]; },
    animEnded: (why: string) => calls.push(`ended:${why}`), knockDown: () => calls.push(`fell:${ag.bodyMode}`), withFoldRelease: (t: string) => t };
  const stopOut: any = await handleTool({ agent: ag } as any, "anim", { bodyMode: "sit", stop: true });
  await handleTool({ agent: ag } as any, "anim", { bodyMode: "sit", ragdoll: true });
  ok(ag.bodyMode === "sit" && calls.includes("stop:null:sit") && calls.includes("fell:sit") && !stopOut.isError, "bodyMode with stop stops, and with ragdoll falls, each after the mode is declared", [calls, stopOut.content?.[0]?.text]); }

// a held frame says what validation left out, as animate does
{ const ag: any = { anims: [], setPose: () => {}, animBegan: () => {}, animEnded: () => {} };
  const out: any = await handleTool({ agent: ag } as any, "anim", { tracks: { hips: [{ t: 0, q: [0, 0, 0, 1] }], notABone: [{ t: 0, q: [0, 0, 0, 1] }] }, mode: "hold" });
  ok(!out.isError && /notABone/.test(out.content[0].text), "a held frame names the bone it left out", out.content[0].text); }

// a new tracks loop stops the earlier one before it's sent; a loop animate refuses leaves it playing
for (const dur of [2, undefined]) {
  const calls: string[] = [];
  const ag: any = { anims: [{ name: "live", kind: "track" }], endTrackLoop: (why: string) => calls.push(`end:${why}`), animate: () => calls.push("animate"),
    animBegan: () => calls.push("began") };
  const out: any = await handleTool({ agent: ag } as any, "anim", { tracks: { hips: [{ t: 0, q: [0, 0, 0, 1] }, { t: 1, q: [0, 0, 0, 1] }] }, mode: "loop", dur });
  ok(dur ? !out.isError && calls.join(",") === "end:replaced,animate,began" : out.isError && /needs dur/.test(out.content[0].text) && calls.length === 0,
    dur ? "a new loop ends the earlier one first, then plays" : "a loop refused for want of dur leaves the earlier one playing", { calls, out });
}
// house 6340433633: the other refusal, a loop with dur but no usable track (every bone unknown), leaves it playing too
{ const calls: string[] = [];
  const ag: any = { anims: [{ name: "live", kind: "track" }], endTrackLoop: (why: string) => calls.push(`end:${why}`), animate: () => calls.push("animate"),
    animBegan: () => calls.push("began") };
  const out: any = await handleTool({ agent: ag } as any, "anim", { tracks: { notABone: [{ t: 0, q: [0, 0, 0, 1] }, { t: 1, q: [0, 0, 0, 1] }] }, mode: "loop", dur: 2 });
  ok(out.isError && /no usable tracks/.test(out.content[0].text) && calls.length === 0, "a loop refused for want of a usable track leaves the earlier one playing", { calls, out }); }

// house 6340433633: the replacement through the agent's own endTrackLoop (it was stubbed): the renderers are sent the
// stop before the new loop, and only the tracks layer ends: a clip playing beside it goes on
{ const { WorldAgent } = await import("../../mcpl/agent.ts");
  const sent: string[] = []; const ag: any = Object.create(WorldAgent.prototype);
  Object.assign(ag, { name: "me", inbox: [], animStops: [], modeTracker: { declared: null, declare() {} }, joined: true, anims: [{ name: "live", kind: "track" }, { name: "dance", kind: "clip", clip: "dance" }],
    ws: { readyState: 1, send: (m: string) => sent.push(m) }, animate: () => sent.push("animate") });
  await handleTool({ agent: ag } as any, "anim", { tracks: { hips: [{ t: 0, q: [0, 0, 0, 1] }, { t: 1, q: [0, 0, 0, 1] }] }, mode: "loop", dur: 2 });
  ok(sent[0] === JSON.stringify({ type: "anim", stop: true }) && sent.indexOf("animate") > 0, "a new loop sends the renderers its stop before the new one", sent);
  ok(ag.anims.some((a: any) => a.name === "dance") && ag.animStops.some((x: any) => x.name === "live" && x.why === "replaced") && !ag.animStops.some((x: any) => x.name === "dance"),
    "…and ends the tracks layer alone: the clip beside it goes on", { anims: ag.anims, stops: ag.animStops }); }

// house 6340433633: anim {stop} with folded wings waits for them to open; a tracks loop begun meanwhile plays in its own
// layer and takes no clip, so the rest clip still comes back (a clip begun meanwhile, the control, keeps its own)
for (const kind of ["track", "clip"]) {
  const { WorldAgent } = await import("../../mcpl/agent.ts"); const ag: any = Object.create(WorldAgent.prototype);
  Object.assign(ag, { name: "me", inbox: [], animStops: [], modeTracker: { declared: null, declare() {} }, joined: false, bodyEpoch: 0, heldPose: null,
    anims: [{ name: "fold", kind: "pose" }, { name: "dance", kind: "clip", clip: "dance" }], wingsFolded: true, clip: "dance",
    restClip: () => "idle-rest", bodyModeNow: () => "stand", stop() { this.clip = "idle"; },
    foldWings: async (fold: boolean) => { await Promise.resolve(); ag.wingsFolded = fold;
      ag.anims.push(kind === "track" ? { name: "live", kind: "track" } : { name: "wave", kind: "clip", clip: "wave" }); if (kind === "clip") ag.clip = "wave"; return { ok: true, text: "" }; } });
  await ag.stopAnims(null);
  ok(kind === "track" ? ag.clip === "idle-rest" : ag.clip === "wave",
    kind === "track" ? "anim {stop}: a tracks loop begun while the wings opened doesn't keep the rest clip from coming back" : "…a clip begun meanwhile keeps its own (the control)", { clip: ag.clip, anims: ag.anims }); }

// occupy on a thing with no seat teaches a whole create call: a socket child of it
{ const ag: any = { socketRec: () => null, thingRef: () => ({ id: "crate-0a1b2c3d" }), foldRecord: () => ({}), socketsOf: () => [], mounts: new Map(),
    myOccupancy: null, name: "me", handle: (id: string) => id.slice(0, 10) };
  const out: any = await handleTool({ agent: ag } as any, "occupy", { to: "crate" });
  ok(out.isError && out.content[0].text.includes(`act {verb: "create", args: {components: {parent: {to: "crate-0a1b"}, transform: {pos: [0, 0.5, 0]}, socket: {name: "seat"}, station: {}}}}`), "occupy's no-seat refusal gives the whole create call (a socket child)", out.content[0].text); }

// the door's seat lines name the door's way off, not a person's X, get up or jump
{ const { describeBody, bodyOf } = await import("../../shared/socket-body.js");
  const script = describeBody("seat", bodyOf({ leaveBy: "script" }), { forAgent: true }), any = describeBody("seat", bodyOf({}), { forAgent: true });
  ok(/vacate \{escape: true\}/.test(script) && !/hold X|get up|jump/.test(script + any) && /vacate, or a move/.test(any), "the door's seat lines say vacate", [script, any]);
  ok(/hold X/.test(describeBody("seat", bodyOf({ leaveBy: "script" }))), "a person's still says hold X (the control)"); }

// somebody who says they're an AI is tagged chat:from-agent (hosts' wake rules read it), whether their software says "ai" or
// the older "agent"; another word, or none, gets no facet, and the word itself always rides along as declares
{ const { pingDelivery } = await import("../../mcpl/ping-wire.ts"); const { MCPL_ADVERTISEMENT, senderFacet } = await import("../../mcpl/declaration.ts");
  const P = (kind: string) => ({ ts: 1, kind, who: "digi", text: "touches your head_top (left hand)" }) as any;
  for (const w of ["ai", "agent"]) ok(["approach", "depart", "touch", "reach"].every((k) => pingDelivery(P(k), w)!.tags.includes("chat:from-agent") && pingDelivery(P(k), w)!.declares === w), `"${w}": every ping carries chat:from-agent, and the word as sent`);
  ok(!JSON.stringify([pingDelivery(P("touch"), "fox"), pingDelivery(P("touch"), null)]).includes("from-agent") && pingDelivery(P("touch"), "fox")!.declares === "fox", "another word, or none: no facet, the word as sent");
  ok(senderFacet("AI") === "chat:from-agent" && ["agents", "aide", "", null].every((w) => senderFacet(w) === null), "senderFacet reads the whole word, nothing near it");
  // house 6340433633: the tag lists say and act are sent with (net-server.ts's onEvent reaches these through event-wire.ts eventTags)
  const { speechTags } = await import("../../mcpl/declaration.ts") as any; const has = (l: string[] | undefined, t: string) => !!l?.includes(t);
  const say = speechTags?.("say", "ai", false), knock = speechTags?.("say", "agent", true), act = speechTags?.("act", "ai"), plain = [speechTags?.("say", "fox", false), speechTags?.("act", null)];
  ok(has(say, "chat:from-agent") && has(say, "chat:ambient") && has(knock, "chat:from-agent") && has(knock, "chat:mention") && has(knock, "chat:addressed") && !has(knock, "chat:ambient")
    && has(act, "chat:from-agent") && has(act, "eidoverse:act") && has(act, "chat:ambient") && plain.every((l) => Array.isArray(l) && !has(l, "chat:from-agent")),
    "say (ambient and addressed) and act from a declared AI carry chat:from-agent; another word, or none, doesn't", { say, knock, act, plain });
  ok(JSON.stringify(MCPL_ADVERTISEMENT).includes("chat:from-agent"), "the advertisement lists chat:from-agent among the core tags it emits"); }

// a ping's channel frame (ping-wire.ts): approach, reach and touch address you; depart is ambient and a system notice;
// a mention rides the say event; and the pending_pings lines
{ const { pingDelivery, pingLine } = await import("../../mcpl/ping-wire.ts"); const { CHAT, EIDO } = await import("../../mcpl/declaration.ts");
  const P = (kind: string, text?: string) => ({ ts: 1, kind, who: "digi", ...(text != null ? { text } : {}) }) as any;
  const a = pingDelivery(P("approach"), null)!;
  ok(a.tags.includes(CHAT.addressed) && a.tags.includes(EIDO.approach) && a.mentioned === true && !a.tags.includes(CHAT.ambient) && !a.tags.includes(CHAT.system)
    && a.text === "* ⟨digi⟩ walked up to you", "approach is addressed + mentioned, not ambient or system, worded 'walked up to you'", a);
  const d = pingDelivery(P("depart", "walked away"), null)!, n = pingDelivery(P("depart", "is no longer nearby"), null)!;
  ok(d.tags.includes(CHAT.ambient) && d.tags.includes(CHAT.system) && d.tags.includes(EIDO.depart) && !d.tags.includes(CHAT.addressed) && d.mentioned === undefined
    && d.text === "* ⟨digi⟩ walked away" && n.text === "* ⟨digi⟩ is no longer nearby", "depart is ambient + system, never addressed or mentioned, in the agent's own who-moved words", [d, n]);
  const r = pingDelivery(P("reach", "reaches toward your shoulder_l (right hand)"), null)!, t = pingDelivery(P("touch", "touches your head_top (left hand)"), "fox")!;
  ok(r.tags.includes(CHAT.addressed) && r.tags.includes(EIDO.reach) && r.mentioned === true && r.text === "* ⟨digi⟩ reaches toward your shoulder_l (right hand)"
    && t.tags.includes(CHAT.addressed) && t.tags.includes(EIDO.touch) && t.mentioned === true, "reach and touch are addressed + mentioned, worded by the agent", [r, t]);
  ok(r.declares === undefined && ![...r.tags, ...t.tags].some((x: string) => /from-/.test(x)), "an undeclared sender carries no declares, and no from- tag is read from a word", [r, t]);
  ok(pingDelivery(P("mention", "hi"), null) === null, "mention pings ride the say event, never this path");
  const lines = [pingLine(P("mention", "come look at this")), pingLine(P("approach")), pingLine(P("depart", "walked away")), pingLine(P("depart", "is no longer nearby")),
    pingLine(P("touch", "touches your head_top (left hand)"))];
  ok(JSON.stringify(lines) === JSON.stringify(["@ ⟨digi⟩: «come look at this»", "≈ ⟨digi⟩ walked up to you", "≈ ⟨digi⟩ walked away", "≈ ⟨digi⟩ is no longer nearby",
    "≈ ⟨digi⟩ touches your head_top (left hand)"]), "the pending_pings lines: mention, approach, depart (both wordings), touch", lines); }

// edit pins what its plan read, taken before the plan awaits anything, so a change that lands
// meanwhile is refused as changed instead of overwritten
{ let comps: any = { label: "old" }; const sent: any[] = [];
  const ag: any = { thingRef: () => ({ id: "lamp-1" }), foldRecord: () => ({ id: "lamp-1", model: "lamp.glb", label: comps.label }), foldedIds: () => ["lamp-1"],
    componentsOf: (id: string) => id === "lamp-1" ? structuredClone(comps) : null, entities: new Map(), st: { entities: {} }, mounts: new Map(),
    // the model's box is awaited while planning: someone else's label lands then
    modelBox: async () => { comps = { label: "someone else's" }; return null; }, handle: (x: string) => x,
    sendOps: async (ops: any[], extra: any) => { sent.push({ ops, extra }); return { ok: true }; } };
  const out: any = await handleTool({ agent: ag } as any, "edit", { id: "lamp-1", set: { "flags.label": "new" } });
  const pin = sent[0]?.extra?.expect;
  ok(JSON.stringify(pin) === JSON.stringify([{ id: "lamp-1", component: "label", value: "old" }]), "edit's write is pinned to the label it read", { pin, out: out.content?.[0]?.text }); }

// edit pins every component it touches, as the plan read it: an unset as well as a set (taking motion away), and
// never a purged one, which the authority counts equal to nothing (replacing a purged label could never go through)
for (const [what, set, comps, want] of [
  ["an unset", { "remove.motion": true }, { motion: { type: "spin", speed: 1 } }, [{ id: "lamp-1", component: "motion", value: { type: "spin", speed: 1 } }]],
  ["a purged component", { "flags.label": "new" }, { label: REDACTED }, null],
] as const) {
  const sent: any[] = [];
  const ag: any = { thingRef: () => ({ id: "lamp-1" }), foldRecord: () => ({ id: "lamp-1", ...(comps as any) }), foldedIds: () => ["lamp-1"],
    componentsOf: () => ({ ...(comps as any) }), entities: new Map(), st: { entities: {} }, mounts: new Map(),
    modelBox: async () => null, handle: (x: string) => x,
    sendOps: async (ops: any[], extra: any) => { sent.push({ ops, extra }); return { ok: true }; } };
  const out: any = await handleTool({ agent: ag } as any, "edit", { id: "lamp-1", set });
  const pin = sent[0]?.extra?.expect ?? null;
  ok(sent.length === 1 && JSON.stringify(pin) === JSON.stringify(want), `edit pins ${what} ${want ? "to the value it read" : "not at all"}`, { pin, out: out.content?.[0]?.text }); }

// a host's Sockets card names its socket children: sockets.del deletes that child (by name or id), nothing else is pinned
{ const sent: any[] = [];
  const front = { parent: { to: "bus-1" }, socket: { name: "front" }, transform: { pos: [0, 1, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] } };
  const recs: Record<string, any> = { "bus-1": { id: "bus-1", model: "bus.glb" }, "seat-1": { id: "seat-1", ...front } };
  const ag: any = { thingRef: () => ({ id: "bus-1" }), foldRecord: (id: string) => recs[id] ?? null, foldedIds: () => Object.keys(recs),
    componentsOf: (id: string) => id === "bus-1" ? {} : structuredClone(front), entities: new Map(), st: { entities: {} }, mounts: new Map(),
    handle: (x: string) => x, modelBox: async () => null, sendOps: async (ops: any[], extra: any) => { sent.push({ ops, extra }); return { ok: true }; } };
  const out: any = await handleTool({ agent: ag } as any, "edit", { id: "bus-1", set: { "sockets.del": "front" } });
  ok(sent.length === 1 && JSON.stringify(sent[0].ops) === '[{"verb":"delete","args":{"id":"seat-1"}}]' && !sent[0].extra?.expect,
    "sockets.del sends a delete of that socket child, unpinned (a socket is a thing of its own)", { sent, out: out.content?.[0]?.text }); }

// the body's read for a pin keeps a purged component as the fold's REDACTED, so a pin can leave it out, and copies the rest
{ const fake: any = Object.create(WorldAgent.prototype);
  const tf = { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] };
  fake.replica = { st: { entities: { "bus-1": { c: { label: REDACTED, transform: tf } } } } };
  const c = fake.componentsOf("bus-1");
  ok(c.label === REDACTED && c.transform !== tf && JSON.stringify(c.transform) === JSON.stringify(tf), "componentsOf keeps a purged component as REDACTED and copies the rest", c); }

// face turns to a thing's world point, not a child's pos, which is local to its parent
for (const where of [{ pos: [10, 0, 10] }, { why: "its parent isn't here" }] as any[]) {
  const faced: number[][] = [];
  const ag: any = { people: new Map(), thingRef: () => ({ id: "cup-1" }), entities: new Map([["cup-1", { id: "cup-1", pos: [0.2, 0.9, 0.1] }]]),
    worldPointOf: () => where, face: (x: number, z: number) => faced.push([x, z]) };
  const out: any = await handleTool({ agent: ag } as any, "face", { target: "cup" });
  ok("pos" in where ? JSON.stringify(faced) === "[[10,10]]" && !out.isError : !faced.length && out.isError && out.content[0].text.includes(where.why),
    "pos" in where ? "face turns to a child's world point" : "face whose thing's point can't be worked out turns nowhere and says why", { faced, out: out.content[0].text }); }

// act {verb: "use"}: the participant's use is logged (ok), but when the script it sets off didn't run (refused, failed, …) the
// tool says so with isError, as for any refusal; a script that ran, ran and changed nothing, or would run (a dry use) is no error
for (const [status, err] of [["ran", false], ["nothing", false], ["would-run", false], ["refused", true], ["failed", true], ["unavailable", true], ["paused", true]] as [string, boolean][]) {
  const ag: any = { thingRef: (v: string) => ({ id: v }), request: async () => ({ ok: true, act: 7, recorded: true, script: { script: "script:bell", id: "bell", status, ...(err ? { code: "scope", why: "no" } : {}) } }) };
  const out: any = await handleTool({ agent: ag } as any, "act", { verb: "use", args: { id: "bell", action: "ring" } });
  ok(!!out.isError === err && /"status": "/.test(out.content[0].text), `act use whose script ${status}: ${err ? "isError" : "no error"}`, out); }
// house 6340433633: on a socket that rides a model part, face and beside-thing say a retry won't help and a point near it will
{ const { effectiveWorldTransform } = await import("../../mcpl/effective.ts"); const { AgentPlaces } = await import("../../mcpl/agent-places.ts");
  const v: any = { entity: (id: string) => (id === "cup-1" ? { pos: [0, 0, 0], socket: { name: "grip", part: "arm" } } : id === "robot" ? { pos: [0, 0, 0] } : undefined), mount: (id: string) => (id === "cup-1" ? { to: "robot" } : undefined) };
  const r: any = effectiveWorldTransform("cup-1", v, 0);
  const faced: number[][] = [];
  const ag: any = { people: new Map(), thingRef: () => ({ id: "cup-1" }), entities: new Map([["cup-1", { id: "cup-1", pos: [0, 0, 0] }]]), worldPointOf: () => ({ why: r.why }), face: (x: number, z: number) => faced.push([x, z]) };
  const out: any = await handleTool({ agent: ag } as any, "face", { target: "cup" });
  const b: any = Object.create(AgentPlaces.prototype); Object.assign(b, { a: { pos: { x: 5, y: 0, z: 5 }, replica: null, worldPointOf: () => ({ why: r.why }), refName: (id: string) => id } });
  const beside = b.besideThing({ id: "cup-1", pos: [0, 0, 0] });
  const says = (t: string) => /part geometry unavailable here/.test(t) && /asking again won't change that/.test(t) && /face \{x, z\}|move \{to: \[x, z\]\}/.test(t);
  ok(!r.ok && !faced.length && out.isError && says(out.content[0].text) && says(beside.refusal ?? ""), "on a part-riding socket, face and beside say a retry won't help and coordinates near it will", { face: out.content[0].text, beside }); }

// a world server in trouble (503) whose body happens to be JSON: a read is the answer only when it is ok (bot #333 r2 174)
{ const sick = Bun.serve({ port: 0, fetch: (r) => new Response(new URL(r.url).pathname === "/check" ? JSON.stringify({ ok: true, fits: true }) : "[]", { status: 503, headers: { "content-type": "application/json" } }) });
  const ag: any = { httpBase: `http://127.0.0.1:${sick.port}`, readHeaders: {}, world: "w", entities: new Map() };
  const geo = Bun.serve({ port: 0, fetch: () => new Response(JSON.stringify({ bbox: { size: [1, 1, 1] }, tris: 12 }), { status: 503, headers: { "content-type": "application/json" } }) });
  const agGeo: any = { httpBase: `http://127.0.0.1:${geo.port}`, readHeaders: {}, world: "w", entities: new Map() };
  const [av, lib, chk, meas]: any[] = await Promise.all([handleTool({ agent: ag } as any, "set_avatar", {}), handleTool({ agent: ag } as any, "library", { kind: "models" }), handleTool({ agent: ag } as any, "measure", { check: true, lib: "x.glb" }), handleTool({ agent: agGeo } as any, "measure", { lib: "x.glb" })]);
  sick.stop(true); geo.stop(true);
  const err = (o: any) => o?.isError && /503/.test(o.content?.[0]?.text ?? "");
  ok(err(av) && err(lib) && err(chk) && err(meas), "a 503 with a JSON body is a failed read, not an empty roster, an empty library, a check's verdict or a measurement", [av, lib, chk, meas].map((o) => o?.content?.[0]?.text?.slice(0, 120))); }

// a world server that takes the request and never answers: the door's read is bounded (tools.ts HTTP_READ_MS), and the
// tool answers as a failed call instead of hanging the agent's turn
{ const { HTTP_READ_MS } = await import("../../mcpl/tools.ts"); const { pause } = await import("../gate/wait.ts");
  const bounds: number[] = [], timeout = AbortSignal.timeout;
  AbortSignal.timeout = (ms: number) => { bounds.push(ms); return timeout.call(AbortSignal, ms); };
  try {
    let hits = 0; const asked = new Set<string>(); const hung = Bun.serve({ port: 0, idleTimeout: 0, fetch: (r) => { hits++; asked.add(new URL(r.url).pathname); return new Promise<Response>(() => {}); } });
    const ag: any = { httpBase: `http://127.0.0.1:${hung.port}`, readHeaders: {} };
    const t0 = performance.now();
    const call = (name: string, args: any) => Promise.race([handleTool({ agent: ag } as any, name, args), pause(`the hang guard: three read bounds, ${name} hung`, 3 * HTTP_READ_MS).then(() => "hung")]);
    let slowHits = 0; const slow = Bun.serve({ port: 0, idleTimeout: 0, fetch: () => (slowHits++, new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("{")); } }), { headers: { "content-type": "application/json" } })) });
    const agSlow: any = { httpBase: `http://127.0.0.1:${slow.port}`, readHeaders: {}, world: "w" };
    const measured = Promise.race([handleTool({ agent: agSlow } as any, "measure", { lib: "x.glb" }), pause("the hang guard: three read bounds, measure hung", 3 * HTTP_READ_MS).then(() => "hung")]);
    const [out, sheet, models, geomHung]: any[] = await Promise.all([call("set_avatar", { avatar: "x" }), call("library", { kind: "avatars" }), call("library", { kind: "models" }), call("measure", { lib: "y.glb" })]);
    ok(Number.isFinite(HTTP_READ_MS) && out !== "hung" && out.isError && hits >= 1 && performance.now() - t0 >= HTTP_READ_MS - 500 && bounds.length >= 4 && bounds.every((ms) => ms === HTTP_READ_MS), "a world server that never answers: set_avatar asks, waits out the read bound and fails, it doesn't hang", { out, hits, ms: performance.now() - t0, bounds });
    // the timeout is said in words, not as AbortSignal's bare "The operation timed out."
    const said = (o: any) => o !== "hung" && o?.isError && /didn't send .* within \d+ s; calling again may work/.test(o.content?.[0]?.text ?? "") && !/operation timed out/i.test(o.content?.[0]?.text ?? "");
    ok(said(out) && said(sheet) && said(models), "…and set_avatar and the library's sheets say the server didn't answer in time, and that a retry may work", [out, sheet, models].map((o) => o?.content?.[0]?.text ?? o));
    ok(said(geomHung), "…and measure, when /geom sends no headers at all, says the same (not the bare timeout message)", geomHung?.content?.[0]?.text ?? geomHung);
    ok(asked.has("/avatars") && asked.has("/library-models") && asked.has("/geom"), "…each of those reads reached the hung server (none timed out before asking)", [...asked]);
    const m: any = await measured;
    ok(said(m) && slowHits >= 1 && /^measure: nothing was measured/.test(m.content[0].text), "…and measure, whose answer's body stalls after the headers (the server sent them), says the server didn't send it in time (not 'isn't geometry')", m?.content?.[0]?.text ?? m);
    hung.stop(true); slow.stop(true);
  } finally { AbortSignal.timeout = timeout; } }

// worlds: a list whose body stalls after the headers, or isn't JSON, is said as such (G2-063), not
// as the bare timeout or parse error the generic catch would pass on
{ const stalled = Bun.serve({ port: 0, fetch: () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("{")); } }), { headers: { "content-type": "application/json" } }) });
  const html = Bun.serve({ port: 0, fetch: () => new Response("<html>sign in</html>", { headers: { "content-type": "text/html" } }) });
  const agOf = (s: { port: number }): any => ({ httpBase: `http://127.0.0.1:${s.port}`, readHeaders: {}, world: "w" });
  const [st, ht]: any[] = await Promise.all([handleTool({ agent: agOf(stalled) } as any, "worlds", {}), handleTool({ agent: agOf(html) } as any, "worlds", {})]);
  stalled.stop(true); html.stop(true);
  ok(st?.isError && st.content[0].text === "worlds: timed out after 4s reading server response; try again shortly", "worlds whose body stalls after the headers says it timed out reading the response (not the bare timeout)", st?.content?.[0]?.text);
  ok(ht?.isError && ht.content[0].text === "worlds: server returned invalid JSON; could not load world list", "worlds whose body isn't JSON says so (not the bare parse error, nor a stopped read: bot #392 32)", ht?.content?.[0]?.text);
  // JSON with no worlds list in it (null, an array, an object without `worlds`) is no answer either: not a known empty map
  // with only this world on it (bot #392 27)
  for (const [what, body] of [["null", "null"], ["an array", "[]"], ["an object without worlds", "{}"]] as const) {
    const odd = Bun.serve({ port: 0, fetch: () => new Response(body, { headers: { "content-type": "application/json" } }) });
    const o: any = await handleTool({ agent: agOf(odd) } as any, "worlds", {});
    odd.stop(true);
    ok(o?.isError && o.content?.[0]?.text === "worlds: server response is missing the worlds list", `worlds whose answer is ${what} says the list is missing (bot #392 27)`, o?.content?.[0]?.text);
  } }

// worlds counts participants: an undeclared one is counted as no kind, never as human (PROTOCOL §6a, AGENTS.md Words)
{ const list = { worlds: [{ name: "w", loaded: true, people: [{ id: "a" }, { id: "b", declares: "agent" }, { id: "c", declares: "ai" }, { id: "d", declares: "fox" }], agents: ["b", "c"] }] };
  const srv = Bun.serve({ port: 0, fetch: () => Response.json(list) });
  const o: any = await handleTool({ agent: { httpBase: `http://127.0.0.1:${srv.port}`, readHeaders: {}, world: "w" } } as any, "worlds", {});
  srv.stop(true); const line = String(o?.content?.[0]?.text ?? "").split("\n").find((l) => l.startsWith("- w")) ?? "";
  ok(/: 4 participants: ⟨a⟩, ⟨b⟩ \(AI\), ⟨c⟩ \(AI\), ⟨d⟩ \(fox\)/.test(line) && !/human/.test(line), "worlds counts 4 participants, reads both AIs as AI and another word as said, and calls nobody human", line); }

// a server that resets mid-body (headers sent, then the socket destroyed) is a read cut off, not a body that isn't
// JSON or geometry: worlds and measure say the connection closed and that a retry may work
{ const { createServer } = await import("node:net");
  const cut = createServer((c) => c.once("data", (d) => { const geom = String(d).startsWith("GET /geom");
    c.write(`HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 1000\r\n\r\n${geom ? '{"bbox":' : '{"worlds":['}`); setTimeout(() => c.destroy(), 50); }));
  await new Promise<void>((r) => cut.listen(0, "127.0.0.1", r));
  const ag: any = { httpBase: `http://127.0.0.1:${(cut.address() as any).port}`, readHeaders: {}, world: "w", entities: new Map() };
  const [w, m]: any[] = await Promise.all([handleTool({ agent: ag } as any, "worlds", {}), handleTool({ agent: ag } as any, "measure", { lib: "x.glb" })]);
  cut.close();
  const t = (o: any) => String(o?.content?.[0]?.text ?? "");
  ok(w?.isError && /^worlds: connection closed while reading world list \(.+\); try again shortly$/.test(t(w)), "worlds whose body is cut off mid-stream says the connection closed and to try again (not 'isn't JSON')", t(w));
  ok(m?.isError && /^measure: connection closed while reading geometry \(.+\); try again shortly$/.test(t(m)), "measure whose body is cut off mid-stream says the connection closed and to try again (not 'isn't geometry')", t(m)); }

console.log(`door-unit-test: ${fails ? `${fails} failed` : "all ok"}`); process.exit(fails ? 1 : 0);
