/**
 * The door's own body state: a tracks loop and treading water, a reach the
 * relay holds to more than one body, a walk carried across a rejoin, and
 * water read at every point of a stride.
 *
 * Run: bun test/mcpl/mcpl-body-test.ts
 *
 * The reach rows run on a bare WorldAgent (no world). The walk rows join a
 * stand-in world on a WebSocket, which then drops the connection, so the
 * rejoin is the agent's own: its snapshot resumes the walk.
 */
import { WorldAgent } from "../../mcpl/agent.ts";
import { noWorldUrl } from "../harness/no-world.ts";
import { pointClass } from "../../shared/protocol/consent.js";
import { wireState } from "../../shared/protocol/replica.js";
import { emptyState } from "../../shared/protocol/fold.js";
import { tryUntil } from "../gate/wait.ts";

let failures = 0;
const check = (label: string, ok: boolean, detail?: string) => {
  console.log(ok ? `  \x1b[32m✓\x1b[0m ${label}` : `  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`);
  if (!ok) failures++;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

console.log("a tracks loop");
{
  // Treading water is a swimmer at rest. A loop started while treading plays on; a swim stroke is a move, and ends it.
  const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() });
  ag.anims = [{ name: "wave", mode: "loop", kind: "track" }];
  ag.clip = "tread"; ag.target = null;
  ag.watchAnim();
  check("a tracks loop plays on while its body treads water", ag.anims.some((a: any) => a.kind === "track"));
  ag.clip = "swim";
  ag.watchAnim();
  check("...and a swim ends it, as a move", !ag.anims.some((a: any) => a.kind === "track"));
}

console.log("a reach held to two bodies");
// Ann stands at the origin and Cal 0.1 m from her, so a point at chest height between them lands in both. Cal stands
// further off, at x = 2, in the frame rows. The relay holds a reach to every body its point lands in (reach-gate.ts
// touched) and strips it if any of them refuses.
const pose = (p: number[], extra: Record<string, unknown> = {}) => ({ p, yaw: 0, speed: 0, clip: "idle", ...extra });
const reacher = (cal: number[], ann: Record<string, unknown> = {}) => {
  const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() });
  ag.people.set("Ann", { id: "Ann", avatar: "", pose: pose([0, 0, 0], ann) });
  ag.people.set("Cal", { id: "Cal", avatar: "", pose: pose(cal) });
  ag.actorIds.set("Ann", "a-ann"); ag.actorIds.set("Cal", "a-cal");
  ag.joined = true;
  ag.reaching.refreshReachReading = async () => {};
  ag.reaching.solveReachEntry = () => ({ state: "pending" });
  return ag;
};
const pushRefusal = (ag: any, r: Record<string, unknown>) => ag.reachRefusals.push({ ...r, seq: ++ag.reachRefusalSeq });
const refusal = (to: string, cls: string, ago = 0) => ({ to, cls, why: "their table says no", limb: "rightHand", ts: Date.now() - ago });
// a refusal said for this reach, not one said earlier and read back (that one's words say when it was said)
const fresh = (r: any, who: string) => r.ok === false && new RegExp(`${who}'s consent refused it`).test(r.text) && /nobody saw your hand there/.test(r.text);
const between = [0.05, 1.2, 0];
const annCls = pointClass([0, 0, 0], between), calCls = pointClass([0, 0, 0], [between[0] - 0.1, between[1], between[2]]);
check("(the point between them lands in both bodies)", !!annCls && !!calCls);
{
  const ag = reacher([0.1, 0, 0]);
  setTimeout(() => pushRefusal(ag, refusal("a-cal", calCls)), 60);
  const r = await ag.reach("rightHand", { p: between });
  check("a reach refused by the second body it lands in is refused", fresh(r, "Cal"), r.text);
  check("...and withdrawn", !ag.reaches.has("rightHand"));
}
{
  const ag = reacher([0.1, 0, 0]);
  setTimeout(() => pushRefusal(ag, refusal("a-ann", annCls)), 60);
  const r = await ag.reach("rightHand", { p: between });
  check("...and so is one refused by the first", fresh(r, "Ann"), r.text);
}
{
  // the relay says a refusal once per REACH_NOTE_MS, so one said a second ago stands for this reach too
  const ag = reacher([0.1, 0, 0]);
  pushRefusal(ag, refusal("a-cal", calCls, 1000));
  const r = await ag.reach("rightHand", { p: between });
  check("a refusal the second body said a moment ago stands for a reach again, with no invitation to try again (12-13: agents reached 11 times)", r.ok === false && /Cal's consent refused it/.test(r.text) && /That refusal was logged/.test(r.text) && !/try again/i.test(r.text), r.text);
  // ...and, since the hand may have shown while that was checked, it doesn't open with "not shown to anyone" (G2-055)
  check("...and says the reach may have appeared, not that it was shown to no one", /may have appeared briefly/.test(r.text) && !/not shown to anyone/.test(r.text), r.text);
}
// A point in a body's own frame lands where its pose draws it. Ann's frame here is turned a quarter about +y by her pose's
// q (a swimmer's whole-body turn), with her yaw left at 0: 2 m in front of her, in her frame, is then at x = 2, in Cal.
const quarter = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
const ahead = [0, 1.2, 2];
const calThere = pointClass([0, 0, 0], [0, 1.2, 0]);
check("(2 m in front of a body is beside it, not in it)", !pointClass([0, 0, 0], ahead) && !!calThere);
{
  const ag = reacher([2, 0, 0], { q: quarter });
  setTimeout(() => pushRefusal(ag, refusal("a-cal", calThere)), 60);
  const r = await ag.reach("rightHand", { p: ahead, space: "Ann" });
  check("a point in a turned body's frame is held to the body it lands in, by its pose's q", fresh(r, "Cal"), r.text);
}
{
  // this body's own frame, turned by its yaw
  const ag = reacher([2, 0, 0]);
  ag.yaw = Math.PI / 2;
  setTimeout(() => pushRefusal(ag, refusal("a-cal", calThere)), 60);
  const r = await ag.reach("rightHand", { p: ahead, space: "self" });
  check("...and so is a point in this body's own frame, by its yaw", fresh(r, "Cal"), r.text);
}
{
  // Ann at twice her size, pitched back a quarter about x by her pose's q (her yaw still 0). A point in her frame is metres
  // at any size (docs/guide/BODY-STATE.md): [0, 2, 1.2] pitched back is [0, 1.2, -2], in Cal standing there. Scaled by her size
  // it would land [0, 2.4, -4], in nobody; turned by her yaw alone, [0, 2, 1.2], in nobody.
  const ag = reacher([0, 0, -2], { q: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2], scale: 2 });
  const local = [0, 2, 1.2];
  check("(that point is beside Ann, not in her)", !ag.reaching.reachHolders({ p: local, space: "Ann" }).some((h: any) => h.name === "Ann"));
  setTimeout(() => pushRefusal(ag, refusal("a-cal", calThere)), 60);
  const r = await ag.reach("rightHand", { p: local, space: "Ann" });
  check("...and in a pitched, scaled body's frame, by her pose's q, the point unscaled by her size", fresh(r, "Cal"), r.text);
}
{
  // a point in a 2x body's own frame is held to her by her capsule at her size: 0.4 m out at 1 m up is in her (0.2 m out at
  // 0.5 m up at authored size), where an authored-size body would have it beside her; 1.5 m out is beside her either way
  const ag = reacher([5, 0, 0], { scale: 2 });
  const own = (p: number[]) => ag.reaching.reachHolders({ p, space: "Ann" }).find((h: any) => h.name === "Ann")?.cls ?? null;
  check("a point 0.4 m out in a 2x body's frame is in her, by her capsule at her size", own([0.4, 1, 0]) === "touch", String(own([0.4, 1, 0])));
  check("...and one 1.5 m out is outside her capsule, not in her", own([1.5, 1, 0]) === null, String(own([1.5, 1, 0])));
}
{
  // a reach that streamed, and is refused later by a body its point lands in that it doesn't name
  const ag = reacher([2, 0, 0], { q: quarter });
  ag.reaches.set("rightHand", { t: { p: ahead, space: "Ann" } });
  const dropped = ag.reaching.dropReachesAt("a-cal", "rightHand", calThere);
  check("a later refusal from a body the reach lands in withdraws it", dropped.length === 1 && !ag.reaches.has("rightHand"), JSON.stringify(dropped));
}
{
  // a refusal from a server that names no limb: the limbs held to that body in the refused class go, another class stays
  const ag = reacher([2, 0, 0]);
  const chest = [2, 1.2, 0], head = [2, 1.65, 0];
  const chestCls = pointClass([0, 0, 0], [0, 1.2, 0]), headCls = pointClass([0, 0, 0], [0, 1.65, 0]);
  check("(Cal's chest and head are different classes)", !!chestCls && !!headCls && chestCls !== headCls, `${chestCls} ${headCls}`);
  ag.reaches.set("rightHand", { t: { p: chest } });
  ag.reaches.set("leftHand", { t: { p: head } });
  const dropped = ag.reaching.dropReachesAt("a-cal", undefined, chestCls);
  check("a refusal that names no limb withdraws the reaches held to that body in its class, and keeps another class",
    !ag.reaches.has("rightHand") && ag.reaches.has("leftHand") && dropped.length === 1, JSON.stringify(dropped));
}

{
  // G3-067: a world point is held to the bodies it lands in by each body's capsule turned by its pose's q, as the relay's
  // bodiesAt unturns it (server/reach-gate.ts): Ann lying back (pitched a quarter about x) has her chest 1.2 m along -z
  const ag = reacher([5, 0, 0], { q: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2] });
  const chest = [0, 0.05, -1.2];
  check("(upright, that point is beside Ann, not in her)", !pointClass([0, 0, 0], chest));
  check("a world point in a lying body's turned capsule is held to her, as the relay holds it (G3-067)",
    ag.reaching.reachHolders({ p: chest }).some((h: any) => h.name === "Ann"), JSON.stringify(ag.reaching.reachHolders({ p: chest })));
  const standing = reacher([5, 0, 0]);
  check("...and one beside an upright body is held to nobody", standing.reaching.reachHolders({ p: chest }).length === 0, JSON.stringify(standing.reaching.reachHolders({ p: chest })));
}
{
  // ...by its q normalised first, as the relay does: it admits a q whose squared length is within 0.02 of one
  // (server/pose-check.ts) and normalises it before it unturns (reach-gate.ts). Near the lying capsule's end, a point
  // that an unnormalised q would class otherwise is held as the relay holds it (bot #392 25)
  const { qRotate, qConj, qNorm } = await import("../../shared/rot.js");
  const s = Math.sqrt(1.019), q = [-Math.SQRT1_2 * s, 0, 0, Math.SQRT1_2 * s];
  const local = (qq: number[], pt: number[]) => qRotate(qConj(qq), pt);
  let edge: number[] | null = null;
  for (let z = -0.3; z >= -2.5 && !edge; z -= 0.002) { const pt = [0, 0.05, z]; if (!!pointClass([0, 0, 0], local(qNorm(q)!, pt)) !== !!pointClass([0, 0, 0], local(q, pt))) edge = pt; }
  check("(a point exists where turning by the unnormalised q would class it otherwise)", !!edge);
  const ag = reacher([5, 0, 0], { q });
  const held = !!edge && ag.reaching.reachHolders({ p: edge }).some((h: any) => h.name === "Ann");
  check("a slightly non-unit q is normalised before a world point is held to its body, as the relay does (bot #392 25)",
    !!edge && held === !!pointClass([0, 0, 0], local(qNorm(q)!, edge)), JSON.stringify({ edge, held }));
}

{
  // #14 S4: fresh refusal matches (target, limb) regardless of client-side class drift; body-revoked for touch
  // drops intimate reaches too; named cooldown compares canonical point names without shadowing another point
  const ag = reacher([2, 0, 0]);
  setTimeout(() => pushRefusal(ag, { to: "a-ann", cls: "intimate", why: "their table says no", limb: "rightHand", point: "custom_wing", ts: Date.now() }), 40);
  const rFresh = await ag.reach("rightHand", { who: "Ann", point: "custom_wing" });
  check("#14 S4 fresh refusal with server class intimate is caught even when local body isn't loaded (S4b)",
    fresh(rFresh, "Ann") && !ag.reaches.has("rightHand"), rFresh.text);

  const agRev = reacher([2, 0, 0]);
  agRev.reaches.set("rightHand", { t: { who: "Cal", point: "chest_front" } });
  agRev.bodyInbox([{ type: "body-revoked", by: "a-cal", class: "touch" }]);
  check("#14 S4 body-revoked for touch withdraws intimate reach too (shared touch gate, S4d)",
    !agRev.reaches.has("rightHand"), JSON.stringify([...agRev.reaches.keys()]));

  const agCool = reacher([2, 0, 0]);
  pushRefusal(agCool, { to: "a-ann", cls: "intimate", why: "prior chest refusal", limb: "rightHand", point: "chest_front", ts: Date.now() - 1000 });
  const rHip = await agCool.reach("rightHand", { who: "Ann", point: "hip_l" });
  check("#14 S4 prior chest_front refusal does not shadow an allowed reach to hip_l (different point, same class)",
    rHip.ok !== false && agCool.reaches.has("rightHand"), rHip.text);

  const agAlias = reacher([2, 0, 0]);
  pushRefusal(agAlias, { to: "a-ann", cls: "touch", why: "prior shoulder refusal", limb: "rightHand", point: "shoulder_l", ts: Date.now() - 1000 });
  const rAlias = await agAlias.reach("rightHand", { who: "Ann", point: "left shoulder" });
  check("#14 S4 cached refusal matches canonical point across wire alias (left shoulder == shoulder_l)",
    rAlias.ok === false && /Ann's consent refused it/.test(rAlias.text) && !agAlias.reaches.has("rightHand"), rAlias.text);

  // R5 S3: cached refusal on `neck_back` must NOT shadow a reach to declared custom `nape` (without targetSpecs both
  // canonicalize to `neck_back` and falsely refuse — pins targetSpecs wiring at agent-reach.ts:237)
  const agSpec = reacher([2, 0, 0]);
  agSpec.reaching.reachBodySync = () => ({ contactSpecs: { nape: { offset: [0, 1.5, -0.1], tier: "social", declared: true }, neck_back: { bone: "neck", tier: "familiar" } } });
  pushRefusal(agSpec, { to: "a-ann", cls: "touch", why: "prior neck_back refusal", limb: "rightHand", point: "neck_back", ts: Date.now() - 1000 });
  const rNape = await agSpec.reach("rightHand", { who: "Ann", point: "nape" });
  check("#14 R5 S3 targetSpecs keeps declared nape distinct from cached neck_back refusal (kills S4-noSpecs)",
    rNape.ok !== false && agSpec.reaches.has("rightHand"), rNape.text);

  // #14 Slice 2: fresh `near` refusal caught + withdrawn, cached `near` cooldown catches same/closer distance without blocking a cup further away
  const agNear = reacher([5, 0, 0]);
  setTimeout(() => pushRefusal(agNear, { to: "a-ann", cls: "near", why: "that's too close to a-ann", limb: "rightHand", ts: Date.now() }), 40);
  const rNearFresh = await agNear.reach("rightHand", { p: [0.45, 1.0, 0] });
  const withdrawnFresh = !agNear.reaches.has("rightHand");
  const rNearCool = await agNear.reach("rightHand", { p: [0.40, 1.0, 0] });
  const withdrawnCool = !agNear.reaches.has("rightHand");
  const rNearFar = await agNear.reach("rightHand", { p: [1.20, 1.0, 0] });
  check("#14 Slice 2 fresh near refusal caught & withdrawn, cached cooldown catches closer repeat, does not block cup at 1.2 m",
    rNearFresh.ok === false && /that's too close to Ann/.test(rNearFresh.text) && withdrawnFresh
    && rNearCool.ok === false && /logged/.test(rNearCool.text) && withdrawnCool
    && rNearFar.ok !== false && agNear.reaches.has("rightHand"),
    JSON.stringify({ fresh: rNearFresh.text, cool: rNearCool.text, far: rNearFar.text, withdrawnFresh, withdrawnCool }));
}

{
  // G2-053: the inbox keeps its newest lines, not every line of the visit, and look's unread cursor moves with a trim
  const ag: any = new WorldAgent({ name: "listener", world: "w", url: noWorldUrl() });
  const { INBOX_MAX } = await import("../../mcpl/agent-senses.ts");
  const hear = (n: number, from: number) => { for (let i = 0; i < n; i++) ag.senses.hearSay({ seq: from + i, ts: from + i, actor: "Ann", args: { text: `line ${from + i}` } }, false); };
  const N = 5000;   // more than INBOX_MAX
  hear(10, 0); ag.look(); hear(N, 10); ag.tick();
  check("the inbox is trimmed to its newest INBOX_MAX lines (G2-053)", ag.inbox.length < N && ag.inbox.length === INBOX_MAX && ag.inbox.at(-1)?.text === `line ${N + 9}`, `${ag.inbox.length} lines`);
  const first = String(ag.look()).split("\n").filter((l: string) => /^  Ann: line /.test(l));
  hear(3, N + 10); ag.tick();
  const next = String(ag.look()).split("\n").filter((l: string) => /^  Ann: line /.test(l));
  check("...and look's unread lines are still the newest, then only what came since", first.at(-1) === `  Ann: line ${N + 9}` && next.join() === [0, 1, 2].map((i) => `  Ann: line ${N + 10 + i}`).join(), `${first.at(-1)} / ${next.join(" | ")}`);
  ag.close();
}
{
  // ...and a trim that took says away is said: channels/open's history (sayHistory) reports older chat even when what's
  // left holds fewer says than it asked for (bot #392 21)
  const ag: any = new WorldAgent({ name: "historian", world: "w", url: noWorldUrl() });
  const { INBOX_MAX } = await import("../../mcpl/agent-senses.ts");
  ag.senses.hearSay({ seq: 1, ts: 1, actor: "Ann", args: { text: "an early say" } }, false);
  for (let i = 0; i < INBOX_MAX + 10; i++) ag.inbox.push({ ts: 10 + i, kind: "arrive", who: `p${i}` });
  ag.senses.hearSay({ seq: 2, ts: 99_999, actor: "Ann", args: { text: "a late say" } }, false);
  ag.tick();
  const h = ag.sayHistory?.(100);
  check("a history after the inbox trimmed a say away says it is truncated (bot #392 21)", h?.says?.length === 1 && h.says[0].text === "a late say" && h.truncated === true, JSON.stringify(h));
  const fresh: any = new WorldAgent({ name: "newcomer", world: "w", url: noWorldUrl() });
  fresh.senses.hearSay({ seq: 1, ts: 1, actor: "Ann", args: { text: "hello" } }, false);
  check("...while one that kept all its says isn't", fresh.sayHistory?.(100)?.truncated === false, JSON.stringify(fresh.sayHistory?.(100)));
  ag.close(); fresh.close();
}

console.log("a walk carried across a rejoin");
{
  // A stand-in world: every join is answered with an empty world's snapshot.
  const snapshot = () => JSON.stringify({ type: "snapshot", dialect: "eidoverse-log", v: 4, chat: null, entries: [], present: [], state: wireState(emptyState()), seq: 0, world: "w" });
  const sockets = new Map<string, any>();
  const world = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(req, server) { return server.upgrade(req) ? undefined : new Response("no", { status: 404 }); },
    websocket: { message(ws, data) { const m = JSON.parse(String(data)); if (m.type === "join") { sockets.set(m.id, ws); ws.send(snapshot()); } } },
  });
  // The authority's answers to "move", which the stand-in leaves to this row: while `held`, an asked move waits (a request
  // the old connection sent, answered only after the rejoin); else it is answered yes at once, at the point asked.
  const walker = (name: string) => {
    const ag: any = new WorldAgent({ name, world: "w", url: `ws://127.0.0.1:${world.port}/ws` });
    const io = { held: true, waiting: [] as ((v: unknown) => void)[], heldCalls: [] as Promise<unknown>[], moves: 0 };
    ag.request = (verb: string, args: any) => {
      if (verb !== "move") return Promise.resolve({ ok: true });
      io.moves++;
      if (!io.held) return Promise.resolve({ ok: true, at: args.to });
      const p = new Promise((res) => io.waiting.push(res));
      io.heldCalls.push(p);
      return p;
    };
    return { ag, io };
  };
  const timedOut = { ok: false, refused: { code: "timeout", reason: "the authority did not answer within 8 s" } };
  // Answer the old connection's held requests with a timeout, and wait for them: once each has settled, a macrotask
  // later every continuation the walk hung on them has run. Returns how many there were.
  const answerLate = async (io: { waiting: ((v: unknown) => void)[]; heldCalls: Promise<unknown>[] }) => {
    for (const answer of io.waiting) answer(timedOut);
    await Promise.all(io.heldCalls);
    await sleep(0);
    return io.heldCalls.length;
  };
  // Drop the connection as a restarting server does, let the body dial again, and wait for its new snapshot.
  const rejoin = async (name: string, ag: any, io: { held: boolean }) => {
    const before = sockets.get(name);
    io.held = false;
    before.close(1001, "restarting");
    return !!(await tryUntil(`${name} rejoined on a new socket`, () => ag.joined && sockets.get(name) !== before, { ms: 5000, step: 20 }));
  };
  {
    // Tracked at the drop: a stretch asked on the old connection is still out, and a shove in flight holds the gate.
    const { ag, io } = walker("tracked");
    await ag.connect();
    ag.target = { x: 0, y: 0, z: 200 };
    ag.trackAt = [0, 0, 0]; ag.trackArrived = true;
    ag.walkGate = { mode: "tracked", permit: [0, 0, 0.5], busy: false, hold: 1 };
    ag.extendPermit(ag.walkGate);   // the old connection's stretch, still out
    const rejoined = await rejoin("tracked", ag, io);
    const asked = io.moves;
    // the resumed walk asks where it stands (one move), then for its next stretch (another)
    const goesOn = !!(await tryUntil("the resumed walk asks where it stands and for its next stretch", () => io.moves >= asked + 2, { ms: 3000, step: 20 }));
    check("a walk carried across a rejoin asks for its next stretch", rejoined && goesOn, JSON.stringify({ rejoined, moves: io.moves, asked, gate: ag.walkGate }));
    const late = await answerLate(io);
    check("...and the old connection's late answer doesn't end it", late === 1 && ag.target !== null && ag.lastWalkRefusal?.code !== "timeout",
      JSON.stringify({ late, target: ag.target, refusal: ag.lastWalkRefusal }));
    ag.close();
  }
  {
    // In sync at the drop: the walk had asked where it stands, and the old connection's answer comes after the rejoin.
    const { ag, io } = walker("syncing");
    await ag.connect();
    ag.target = { x: 0, y: 0, z: 200 };
    ag.trackAt = null; ag.trackArrived = false;
    ag.walkGate = { mode: "sync", permit: null, busy: false };
    ag.syncWalkGate(ag.walkGate);   // where it stands, asked on the old connection
    const rejoined = await rejoin("syncing", ag, io);
    const asked = io.moves;
    const goesOn = !!(await tryUntil("the resumed walk asks where it stands and for its next stretch", () => io.moves >= asked + 2, { ms: 3000, step: 20 }));
    check("a walk still finding where it stands at the drop is resumed too, and asks for its next stretch", rejoined && goesOn, JSON.stringify({ rejoined, moves: io.moves, asked, gate: ag.walkGate }));
    const late = await answerLate(io);
    check("...and the old connection's late answer doesn't end it", late === 1 && ag.target !== null && ag.lastWalkRefusal?.code !== "timeout",
      JSON.stringify({ late, target: ag.target, refusal: ag.lastWalkRefusal }));
    ag.close();
  }
  {
    // Closed while the snapshot's view is still being read (a slow terrain read): the late read must not revive the body (bot #333 13).
    const ag: any = new WorldAgent({ name: "closedmid", world: "w", url: `ws://127.0.0.1:${world.port}/ws` });
    let release = () => {}, reading = false;
    const real = ag.applyView.bind(ag);
    ag.applyView = async (...a: any[]) => { reading = true; await new Promise<void>((r) => { release = r; }); return real(...a); };
    const joining = ag.connect().then(() => "resolved", (e: Error) => e.message);
    await tryUntil("the join reaches applyView", () => reading, { ms: 3000, step: 10 });
    ag.close();
    release();
    const how = await joining;
    check("a body closed while its snapshot was read stays closed: not joined, no ticker", reading && !ag.joined && !ag.ticker,
      JSON.stringify({ entered: reading, joined: ag.joined, ticker: !!ag.ticker, how }));
    if (ag.ticker) clearInterval(ag.ticker);
  }
  world.stop(true);
}

console.log("water at every point of a stride (#101)");
{
  // From a dry pocket under the level, a ledge too high to step onto is deep water a swimmer floats over: the world's
  // level is asked where the stride lands (the mover's and the authority's law), not once where it started.
  const ag: any = new WorldAgent({ name: "me", world: "w", url: noWorldUrl() });
  ag.joined = true; ag.water = { level: 2 }; ag.bodyH = 0.8;
  ag.st = { entities: { dome: { pos: [0, -1, 0], zone: { shape: "box", size: [4, 4, 4] }, "water-exclusion": {} } } };
  ag.heightAt = (x: number) => (x > 2 ? 1.2 : 0);
  ag.pos = { x: 0, y: 0, z: 0 }; ag.target = { x: 5, z: 0, run: false, tolerance: 0.1 };
  for (let i = 0; i < 400 && ag.target; i++) ag.tick();
  check("a walk out of a dry pocket swims onto the submerged ledge ahead instead of stopping at it", ag.pos.x > 2.5 && ag.clip !== "walk", JSON.stringify({ pos: ag.pos, clip: ag.clip, target: ag.target }));
}

console.log(failures ? `\x1b[31m${failures} failed\x1b[0m` : "\x1b[32mall checks passed\x1b[0m");
process.exit(failures ? 1 : 0);
