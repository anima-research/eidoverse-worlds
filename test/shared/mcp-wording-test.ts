// The door's refusals say what didn't happen, why, and what to do instead, with the agent's own value where that was
// the problem. Run: bun test/shared/mcp-wording-test.ts
// Main's test (#270), carried into the revised protocol (#260): a folded tool (tools.ts TOOL_ALIASES,
// TOOL_FOLDS) is checked through the tool that
// does it now; a refusal that moved to the world's authority is gone
// here, with a note saying where its code is pinned (its words are the authority's, not pinned here). body_state/reach use this protocol's facts: o.pose.clip is a clip,
// a seat is left with vacate, a reach is released with reach {release: true}.
import { noWorldUrl } from "../harness/no-world.ts";
import { mkCheck } from "../harness/harness.ts";
import { withFakeClock } from "../harness/fake-clock.ts";
import { tryUntil } from "../gate/wait.ts";
import { handleTool, screenshotTool, screenshotCallBudgetMs, screenshotClock, TOOLS } from "../../mcpl/tools.ts";
import { shown } from "../../shared/shown.js";
import { WorldAgent } from "../../mcpl/agent.ts";
import { BodyStateReader } from "../../mcpl/body-state.ts";
import { ReachBody } from "../../mcpl/physics.ts";
import { CONTACT_POINTS } from "../../shared/contact.js";
import { CLIP_SLOTS } from "../../shared/clip-defs.js";
import { SWIM_CLIPS } from "../../shared/swim-pose.js";
import { fixture, postureFixture } from "../fixtures/body-fixture.ts";
import { wireState } from "../../shared/protocol/replica.js";
import { emptyState } from "../../shared/protocol/fold.js";

const { check, tally } = mkCheck();
// The wording checks read ONE answer from the world server; the screenshot tool's retries have their own checks below.
const ONCE = { budgetMs: 0 };
const shotTries = new Map<string, number>();
let lastShotBudget: string | null = null, oldAsks = 0;   // the ?budget= the tool sent on its latest /screenshot
const PNG_1PX = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWZkAAAAASUVORK5CYII=", "base64");
const said = (r: any) => String(r?.content?.[0]?.text ?? "");

// Bodies for body_state: the fixture rig, one without a left forearm, one
// with no humanoid skeleton at all, and one whose bones loop.
const glb = (g: any) => {
  let json = JSON.stringify(g);
  json += " ".repeat((4 - Buffer.byteLength(json) % 4) % 4);
  const b = Buffer.alloc(20 + Buffer.byteLength(json));
  b.writeUInt32LE(0x46546c67, 0); b.writeUInt32LE(2, 4); b.writeUInt32LE(b.length, 8);
  b.writeUInt32LE(b.length - 20, 12); b.writeUInt32LE(0x4e4f534a, 16); b.write(json, 20);
  return b;
};
const rigJson = () => JSON.parse(fixture().subarray(20).toString());
const oneArmed = rigJson(); delete oneArmed.extensions.VRMC_vrm.humanoid.humanBones.leftLowerArm;
const flat = { asset: { version: "2.0" }, nodes: [] };
// the root hangs under the head, so the hips' ancestors come round to them again
const looped = rigJson(); looped.nodes[looped.extensions.VRMC_vrm.humanoid.humanBones.head.node].children.push(0);
// the neck named on the head's own node, as some models have it
const sharedNeck = rigJson(); sharedNeck.extensions.VRMC_vrm.humanoid.humanBones.neck.node = sharedNeck.extensions.VRMC_vrm.humanoid.humanBones.head.node;
const library = new Map<string, Uint8Array>([["body.vrm", fixture()], ["one-armed.vrm", glb(oneArmed)],
  ["flat.vrm", glb(flat)], ["looped.vrm", glb(looped)], ["shared-neck.vrm", glb(sharedNeck)],
  ["broken.vrm", new TextEncoder().encode("not a model at all")], ["idle.vrma", postureFixture("idle")]]);

// A stand-in world server: just the routes these tools read.
let roster: { name: string; path: string }[] = [{ name: "aria", path: "avatars/aria.vrm" }, { name: "bo", path: "avatars/bo.vrm" }];
const world = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
  const u = new URL(req.url);
  if (u.pathname === "/avatars") return Response.json(roster);
  if (u.pathname === "/library-models") return Response.json([]);
  // a world server from before the rename (shared/shims.js, by "door"): its /screenshot is a missing client file, "not found"
  if (u.pathname === "/snap") { oldAsks++; return u.searchParams.get("follow") === "older" ? new Response(PNG_1PX, { headers: { "content-type": "image/png" } }) : new Response("not found", { status: 404 }); }
  if (u.pathname === "/screenshot" && u.searchParams.get("follow") === "older") return new Response("not found", { status: 404 });
  if (u.pathname === "/screenshot") {
    // The broker's answers (server/screenshots.ts), in its order: the renderer asked for, then the
    // body followed. The body's name also picks how the world's renderers answer; any other name
    // finds none of the kind asked for serving.
    const renderer = u.searchParams.get("renderer"), follow = u.searchParams.get("follow");
    lastShotBudget = u.searchParams.get("budget");
    if (follow === "hang") {
      shotTries.set("hang", (shotTries.get("hang") ?? 0) + 1);
      req.signal.addEventListener("abort", () => shotTries.set("hang-aborted", (shotTries.get("hang-aborted") ?? 0) + 1));
      return new Promise<Response>(() => {});
    }
    // "<answer>-<n>": refuse n times with that answer, then serve a picture (the retry checks below). Like the real
    // server, the passing refusals carry Retry-After; a proxy's 502 does not.
    const later = /^(loading|busy|busy60|slow|proxied)-(\d+)$/.exec(follow ?? "");
    if (later) {
      const seen = (shotTries.get(follow!) ?? 0) + 1; shotTries.set(follow!, seen);
      if (seen > Number(later[2])) return new Response(PNG_1PX, { headers: { "content-type": "image/png" } });
      const [msg, st] = later[1] === "loading" ? ["the renderer is still loading this world — 1 model still loading (0 in); try again in a few seconds", 503]
        : later[1] === "busy" || later[1] === "busy60" ? ["renderers busy; retry in a few seconds", 429]
        : later[1] === "slow" ? ["renderer timed out", 504] : ["<html>bad gateway</html>", 502];
      const retryAfter = later[1] === "loading" ? "2" : later[1] === "proxied" ? null : later[1] === "busy60" ? "60" : "1";
      // a proxy's 502 is its own HTML page; the world server answers in plain text
      return new Response(msg as string, { status: st as number, headers: {
        ...(retryAfter ? { "retry-after": retryAfter } : {}), ...(later[1] === "proxied" ? { "content-type": "text/html" } : {}) } });
    }
    if (follow === "badimage") {
      shotTries.set("badimage", (shotTries.get("badimage") ?? 0) + 1);
      return new Response("renderer could not supply a valid image", { status: 502 });   // the world server's own 502
    }
    const [said, status] = renderer !== "auto" && renderer !== "browser" && renderer !== "unreal" ? ["renderer must be auto, unreal, or browser", 400]
      : follow === "gone" ? ['"gone" is not present in "w"', 404]
      : follow === "busy" ? ["renderers busy; retry in a few seconds", 429]
      : follow === "slow" ? ["renderer timed out", 504]
      : follow === "proxied" ? ["<html>\n  <h1>502 Bad Gateway</h1>\n</html>\n", 502]   // a proxy in front of the server
      : follow === "blank" ? [" \n ", 502]
      : renderer === "unreal" ? ['no unreal renderer is currently serving world "w"', 503]
      : ['no renderer is currently serving world "w"', 503];
    return new Response(said as string, { status: status as number });
  }
  if (u.pathname === "/worlds") return new Response("broken", { status: 500 });
  if (u.pathname === "/geom") return u.searchParams.get("id") === "err"
    ? Response.json({ error: 'no entity "err" in w' }, { status: 404 })
    : new Response("not json");
  if (u.pathname === "/animations") return Response.json([{ name: "idle", path: "idle.vrma" }]);
  if (u.pathname.startsWith("/library/")) {
    const bytes = library.get(decodeURIComponent(u.pathname.slice("/library/".length)));
    return bytes ? new Response(bytes) : new Response("no", { status: 404 });
  }
  return new Response("no", { status: 404 });
} });
const worldBase = `http://127.0.0.1:${world.port}`;
const gone = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
const goneBase = `http://127.0.0.1:${gone.port}`;
gone.stop(true);

const agent: any = {
  httpBase: `http://127.0.0.1:${world.port}`, world: "w", name: "me", inspects: () => true, seesThing: () => true,   // a builder's tools (perceive.js)
  entities: new Map(), people: new Map(), pos: { x: 0, y: 0, z: 0 }, yaw: 0,
  heightAt: () => 0, verbs: [] as unknown[], verb(v: string, a: unknown) { this.verbs.push([v, a]); }, face() {},
  // Names resolve as a body resolves them; requests go to a stand-in authority that takes them.
  thingRef: WorldAgent.prototype.thingRef, requests: [] as unknown[],
  async request(v: string, a: unknown) { this.requests.push([v, a]); return { ok: true }; },
};
const ctx: any = { agent, canPush: () => false, heldActivity: [], cursor: { caughtUpTo: null } };
const call = (name: string, args: Record<string, unknown> = {}) => handleTool(ctx, name, args);

try {
  console.log("\nTOOLS");
  const unknown = await call("fly_to_the_moon");
  check("an unknown tool is named, and nothing ran",
    unknown.isError === true && said(unknown) === `there's no tool named "fly_to_the_moon" on this server, so nothing ran; your tool list has the ones it serves`, said(unknown));
  // A rehearsal tool is a fold here (TOOL_FOLDS): it says what does it now.
  const rehearsal = await call("rehearse_down");
  check("a rehearsal tool says no tool runs it now, and nothing ran",
    rehearsal.isError === true && said(rehearsal) === "rehearse_down folded into a general tool: no tool: a bench calls the agent's flightBodyDown directly — nothing ran", said(rehearsal));
  check("face names the missing target",
    /^nothing here is called "ghost", so you didn't turn; look lists/.test(said(await call("face", { target: "ghost" }))));
  check("face with nothing to face shows both forms",
    /face \{x: 4, z: -2\} or face \{target:/.test(said(await call("face", {}))));
  const noText = await call("say", {});
  check("say without text says what was sent", noText.isError === true && /so nothing was said; you sent nothing$/.test(said(noText)), said(noText));
  check("...and a text that isn't a string shows its value", /you sent 42$/.test(said(await call("say", { text: 42 }))));
  const partial = await call("say", { text: "hi", utt: -1 });
  check("a broken spoken line names each part as sent",
    partial.isError === true && /\(you sent spoken nothing, utt -1, t0 nothing\)/.test(said(partial)) && /send only text/.test(said(partial)), said(partial));
  // ragdoll folded into anim {ragdoll} and act {verb: "shove"} (TOOL_FOLDS): it says which, and runs nothing.
  const ragdoll = await call("ragdoll", {});
  check("ragdoll says what knocks a body over now, and that nothing ran",
    ragdoll.isError === true && /^ragdoll folded into a general tool: anim \{ragdoll: true, target\?\} .*act \{verb: "shove", args: \{target, strength\?\}\} — nothing ran$/.test(said(ragdoll)), said(ragdoll));
  const tracks = { leftUpperArm: [{ t: 0, q: [0, 0, 0, 1] }, { t: 0.5, q: [0, 0, -0.7, 0.7] }] };
  check("anim's tracks without dur say what was sent",
    /^animate needs dur, the length in seconds and more than 0, so nothing played; you sent nothing$/.test(said(await call("anim", { tracks }))));
  // spawn is an old name: an unknown tool now (Mica 11-05), refused with the unknown-tool words, and nothing ran
  const noLib = said(await call("spawn", { query: "zzz" }));
  check("spawn is refused as an unknown tool, and nothing ran",
    noLib === `there's no tool named "spawn" on this server, so nothing ran (did you mean create?); your tool list has the ones it serves`, noLib);
  // place's id is the world's authority's to resolve here (namedThings passes an unknown name on, for the
  // authority's own not-found words, spec/refusal-codes.json), so main's two door-side place refusals have no door here.
  const noBody = said(await call("set_avatar", { avatar: "zed" }));
  check("set_avatar names the roster and what a slash means",
    /^no body named "zed" is on the roster, so you're still wearing your current body\. The roster has: aria, bo\. A path with a slash/.test(noBody), noBody);
  check("library_sheet past the end names the pages there are",
    said(await call("library", { kind: "avatars", page: 5 })) === "no page 5: there are 2 avatars on 1 page, so pass a page from 1 to 1");
  roster = [];
  check("...and an empty roster says there's nothing to show",
    said(await call("library", { kind: "avatars", page: 1 })) === "there are no avatars to show yet");
  const emptyRoster = said(await call("set_avatar", { avatar: "zed" }));
  check("set_avatar with an empty roster says it's empty, not an empty list",
    emptyRoster === `no body named "zed" is on the roster, so you're still wearing your current body. The roster is empty. A path with a slash names a library model instead.`, emptyRoster);
  const single = await call("travel", { world: "annex" });
  check("travel on a single-world door says the door fronts one world, which its operator chooses",
    single.isError === true && said(single) === "travel isn't available on this server: it fronts a single world, so you stayed where you are; its operator chooses that world (WORLD_NAME)", said(single));
  const shot = said(await screenshotTool(agent, "first", undefined, "auto", {}, ONCE));
  check("a screenshot the server refused gives its status and its answer, with no quotes nested in ours",
    shot === `screenshot: no picture was taken; the world server answered 503 (no renderer is currently serving world "w"), so try again in a while`, shot);
  const unrealOnly = said(await screenshotTool(agent, "first", undefined, "unreal", {}, ONCE));
  check("...an Unreal-only one with none there says to try again, or that browser can get one",
    unrealOnly === `screenshot: no picture was taken; the world server answered 503 (no unreal renderer is currently serving world "w"), so try again in a while, or ask for renderer "browser"`, unrealOnly);
  const unrealAway = said(await screenshotTool({ ...agent, name: "gone" }, "first", undefined, "unreal", {}, ONCE));
  check("...but an Unreal-only one refused for another reason gets that reason's remedy",
    unrealAway === `screenshot: no picture was taken; the world server answered 404 ("gone" is not present in "w"), so calling again works only once what it says has changed`, unrealAway);
  const badRenderer = said(await screenshotTool(agent, "first", undefined, "Unreal", {}, ONCE));
  check("...a renderer the server refuses says the same arguments won't change that",
    badRenderer === "screenshot: no picture was taken; the world server answered 400 (renderer must be auto, unreal, or browser), so calling again with the same arguments won't change that", badRenderer);
  const away = said(await screenshotTool({ ...agent, name: "gone" }, "first", undefined, "auto", {}, ONCE));
  check("...a body that isn't in the world says calling again works once what the server said has changed",
    away === `screenshot: no picture was taken; the world server answered 404 ("gone" is not present in "w"), so calling again works only once what it says has changed`, away);
  check("...and a world server's own 404 is not asked again by the old route name", oldAsks === 0, `${oldAsks} asks of /snap`);
  // a world server not yet updated has no /screenshot: the door asks its old /snap once, says so once, and the picture comes back
  { const warns: string[] = [], warn = console.warn; console.warn = (m: string) => { warns.push(String(m)); };
    try {
      const older = await screenshotTool({ ...agent, name: "older" }, "first", undefined, "auto", {}, ONCE);
      const again = await screenshotTool({ ...agent, name: "older" }, "first", undefined, "auto", {}, ONCE);
      check("a world server from before the rename still gives a picture, by its old /snap, and the door says so once",
        [older, again].every((o: any) => o?.content?.[0]?.type === "image") && oldAsks === 2 && warns.filter((w) => w.startsWith("[shim] this world server has no /screenshot yet")).length === 1, { oldAsks, warns, older: said(older) });
    } finally { console.warn = warn; } }
  const busy = said(await screenshotTool({ ...agent, name: "busy" }, "first", undefined, "auto", {}, ONCE));
  check("...busy renderers say a few seconds",
    busy === "screenshot: no picture was taken; the world server answered 429 (renderers busy; retry in a few seconds), so try again in a few seconds", busy);
  const slow = said(await screenshotTool({ ...agent, name: "slow" }, "first", undefined, "auto", {}, ONCE));
  check("...a renderer that timed out says a while",
    slow === "screenshot: no picture was taken; the world server answered 504 (renderer timed out), so try again in a while", slow);
  const proxied = said(await screenshotTool({ ...agent, name: "proxied" }, "first", undefined, "auto", {}, ONCE));
  check("...an answer over several lines reads as one",
    proxied === "screenshot: no picture was taken; the world server answered 502 (<html> <h1>502 Bad Gateway</h1> </html>), so try again in a while", proxied);
  const blank = said(await screenshotTool({ ...agent, name: "blank" }, "first", undefined, "auto", {}, ONCE));
  check("...and an answer of nothing but whitespace gives the status alone",
    blank === "screenshot: no picture was taken; the world server answered 502, so try again in a while", blank);
  // A first call should come back with a picture: "not yet" answers are asked again within the call's budget.
  // The retry loop's pauses run on a virtual clock (tools.ts screenshotClock): each is recorded and moves it at once.
  const pauses: number[] = []; let vt = 0; const realNow = screenshotClock.now;
  screenshotClock.now = () => realNow() + vt; screenshotClock.pause = async (ms) => { pauses.push(ms); vt += ms; };
  const paused = () => pauses.splice(0).join(",");
  const img = (r: any) => r?.content?.some((c: any) => c.type === "image") && r.isError !== true;
  for (const [who, what, wait] of [["loading-1", "a renderer still loading the world (503)", "2000"], ["busy-1", "busy renderers (429, after its retry-after)", "1000"],
    ["slow-1", "a frame that came too late (504)", "1000"], ["proxied-1", "a proxy cutting the wait (502)", "2000"]] as const) {
    const r = await screenshotTool({ ...agent, name: who }, "first", undefined, "auto", {}, { budgetMs: 20_000 }), p = paused();
    check(`a first call that met ${what} once still comes back with the picture, after its ${wait} ms pause`, img(r) && shotTries.get(who) === 2 && p === wait, `${said(r)} tries=${shotTries.get(who)} pauses=${p}`);
  }
  {
    const r = await screenshotTool({ ...agent, name: "loading-2" }, "first", undefined, "auto", {}, { budgetMs: 20_000 }), p = paused();
    check("…and one refused twice, after two pauses of 2 s", img(r) && shotTries.get("loading-2") === 3 && p === "2000,2000", `${said(r)} pauses=${p}`);
  }
  {
    // a budget that runs out: the last answer, saying how many tries and how long
    const r = await screenshotTool({ ...agent, name: "loading-99" }, "first", undefined, "auto", {}, { budgetMs: 8_000 }), p = paused();
    check("a world still loading after the whole budget gives its answer, how many tries, and how long (one 2 s pause: a second would leave under 5 s to try)",
      r.isError === true && p === "2000" && /^screenshot: no picture was taken; the world server answered 503 \(the renderer is still loading this world — 1 model still loading \(0 in\); try again in a few seconds\) after 2 tries over 2 s, so try again in a while$/.test(said(r)), `${said(r)} pauses=${p}`);
  }
  {
    // what asking again cannot change is not asked again
    paused();
    const gone = await screenshotTool({ ...agent, name: "gone" }, "first", undefined, "auto", {}, { budgetMs: 20_000 });
    const unreal = await screenshotTool(agent, "first", undefined, "unreal", {}, { budgetMs: 20_000 });
    const bad = await screenshotTool(agent, "first", undefined, "Unreal", {}, { budgetMs: 20_000 });
    const noRoamer = await screenshotTool(agent, "first", undefined, "auto", {}, { budgetMs: 20_000 });
    check("a body that isn't there (404), an Unreal-only ask with none serving, bad arguments, and no renderer with no roamer to send (no Retry-After) are answered at once",
      [gone, unreal, bad, noRoamer].every((r) => r.isError) && !/tries/.test(said(gone) + said(unreal) + said(bad) + said(noRoamer)) && paused() === "", "a pause was taken");
  }
  {
    // a proxy's bare 502, again and again (a server restarting behind it): tried once more, then answered
    const r = await screenshotTool({ ...agent, name: "proxied-9" }, "first", undefined, "auto", {}, { budgetMs: 20_000 }), p = paused();
    check("a proxy's 502 without Retry-After is tried once more, then answered: not held for the whole budget",
      r.isError === true && shotTries.get("proxied-9") === 2 && /after 2 tries over 2 s/.test(said(r)) && p === "2000", `${said(r)} pauses=${p}`);
    const own = await screenshotTool({ ...agent, name: "badimage" }, "first", undefined, "auto", {}, { budgetMs: 20_000 });
    check("…but the world server's own 502 (no valid image) is answered at once, not asked again",
      own.isError === true && shotTries.get("badimage") === 1 && !/tries/.test(said(own)), `${said(own)} tries=${shotTries.get("badimage")}`);
  }
  {
    // the tool tells the server what is left of the call, and nothing when it asks once
    await screenshotTool({ ...agent, name: "loading-0" }, "first", undefined, "auto", {}, { budgetMs: 20_000 });
    const sent = Number(lastShotBudget);
    check("the tool sends the server what is left of its budget (?budget=)", sent > 15_000 && sent <= 20_000, String(lastShotBudget));
    await screenshotTool({ ...agent, name: "loading-0" }, "first", undefined, "auto", {}, ONCE);
    check("…and no budget when it asks once", lastShotBudget === null, String(lastShotBudget));
  }
  {
    // SCREENSHOT_CALL_BUDGET_MS: 57 s unset or empty, 0 asks once, up to 600000; anything else is said once and ignored
    const saved = process.env.SCREENSHOT_CALL_BUDGET_MS, warns: string[] = [], warn = console.warn;
    console.warn = (...a: unknown[]) => { warns.push(a.join(" ")); };
    const at = (v: string | undefined) => { if (v === undefined) delete process.env.SCREENSHOT_CALL_BUDGET_MS; else process.env.SCREENSHOT_CALL_BUDGET_MS = v; return screenshotCallBudgetMs(); };
    const got = [at(undefined), at(""), at("0"), at("20000"), at("600000"), at("600001"), at("-1"), at("soon")];
    console.warn = warn; if (saved === undefined) delete process.env.SCREENSHOT_CALL_BUDGET_MS; else process.env.SCREENSHOT_CALL_BUDGET_MS = saved;
    check("SCREENSHOT_CALL_BUDGET_MS: unset/empty 57 s, 0 once, 20000, the 600000 cap; past it, negative or junk → 57 s",
      JSON.stringify(got) === JSON.stringify([57_000, 57_000, 0, 20_000, 600_000, 57_000, 57_000, 57_000]), JSON.stringify(got));
    check("…and a bad value is said once, not on every call", warns.length === 1 && /SCREENSHOT_CALL_BUDGET_MS="600001" is not a number of ms from 0 to 600000; using 57000/.test(warns[0]), JSON.stringify(warns));
  }
  {
    // its old name SNAP_CALL_BUDGET_MS (shared/shims.js) is still read, said once with the new name; the new name wins when both are set
    const keep = { n: process.env.SCREENSHOT_CALL_BUDGET_MS, o: process.env.SNAP_CALL_BUDGET_MS }, warns: string[] = [], warn = console.warn;
    console.warn = (...a: unknown[]) => { warns.push(a.join(" ")); };
    delete process.env.SCREENSHOT_CALL_BUDGET_MS; process.env.SNAP_CALL_BUDGET_MS = "20000";
    const old = [screenshotCallBudgetMs(), screenshotCallBudgetMs()];
    process.env.SCREENSHOT_CALL_BUDGET_MS = "30000"; const both = screenshotCallBudgetMs();
    console.warn = warn;
    for (const [k, v] of [["SCREENSHOT_CALL_BUDGET_MS", keep.n], ["SNAP_CALL_BUDGET_MS", keep.o]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    check("the old SNAP_CALL_BUDGET_MS is still read, and said once with its new name; the new one wins over it",
      JSON.stringify(old) === "[20000,20000]" && both === 30_000 && warns.length === 1 && /\[shim\] SNAP_CALL_BUDGET_MS is the old name of SCREENSHOT_CALL_BUDGET_MS/.test(warns[0]), JSON.stringify({ old, both, warns }));
  }
  {
    // a server asking for a long pause (Retry-After: 60) is waited at most 10 s; with 17 s of budget that still leaves a
    // try (without the cap, 60 s would not fit and the call would be answered at once, with no picture)
    const r = await screenshotTool({ ...agent, name: "busy60-1" }, "first", undefined, "auto", {}, { budgetMs: 17_000 }), p = paused();
    check("a Retry-After past 10 s is waited 10 s, and a try that fits the budget still comes back with the picture",
      img(r) && shotTries.get("busy60-1") === 2 && p === "10000", `${said(r)} pauses=${p}`);
  }
  {
    // a server that takes the request and never answers: the backstop ends the call, and says what happened
    const backstops: number[] = [], realTimeout = AbortSignal.timeout, frozen = Date.now(); let fired = 0;
    AbortSignal.timeout = (ms: number) => { backstops.push(ms); const s = realTimeout.call(AbortSignal, ms); s.addEventListener("abort", () => { fired = ms; }); return s; };
    const r = await withFakeClock({ date: () => frozen + fired }, () =>
      screenshotTool({ ...agent, name: "hang" }, "first", undefined, "auto", {}, { budgetMs: 1_000, noAnswerGraceMs: 500 }).finally(() => { AbortSignal.timeout = realTimeout; }));
    const waited = Number(/gave no answer in (\d+) s;/.exec(said(r))?.[1]);
    check("a server that never answers is reported as giving no answer (it may still be taking the picture), not as unreachable",
      r.isError === true && /^screenshot: the world server gave no answer in \d+ s; it may still be taking the picture, so try again in a few seconds$/.test(said(r)) && waited === 2, said(r));
    await tryUntil("the server sees the call give up", () => shotTries.get("hang-aborted") === 1, { ms: 3000 });
    check("…the call asked once and gave up after its budget plus the grace (1.5 s), closing the request it sent",
      shotTries.get("hang") === 1 && JSON.stringify(backstops) === "[1500]" && shotTries.get("hang-aborted") === 1,
      `asked ${shotTries.get("hang")}, backstops ${JSON.stringify(backstops)}, aborted ${shotTries.get("hang-aborted")}`);
  }
  const worldsDown = said(await call("worlds"));
  check("worlds names the server's status", /^worlds: the world server answered 500, so the list isn't known/.test(worldsDown), worldsDown);
  const notGeometry = said(await call("measure", { id: "x" }));
  check("measure says the server's answer wasn't JSON, with its status",
    notGeometry === "measure: server returned 200 with invalid JSON", notGeometry);
  const geomError = said(await call("measure", { id: "err" }));
  check("measure gives the server's status and its error, with no quotes nested in ours",
    geomError === `measure: the world server answered 404 (no entity "err" in w), so nothing was measured`, geomError);
  agent.httpBase = goneBase;
  check("a screenshot from a server that's gone says no picture arrived",
    /^screenshot failed: no picture arrived from the world server \(.+\); try again/.test(said(await screenshotTool(agent, "first", undefined, "auto", {}, ONCE))));
  {
    paused(); const r = await screenshotTool(agent, "first", undefined, "auto", {}, { budgetMs: 20_000 }), p = paused();
    check("a world server that can't be reached is tried once more, then answered in seconds, not held for the budget",
      r.isError === true && /^screenshot failed: no picture arrived from the world server \(.+\) after 2 tries over 2 s; try again in a moment$/.test(said(r)) && p === "2000", `${said(r)} pauses=${p}`);
  }
  check("worlds from a server that's gone says it didn't answer",
    /^worlds: the world server didn't answer \(.+\), so the list isn't known/.test(said(await call("worlds"))));
  const geomGone = said(await call("measure", { id: "x" }));
  check("measure from a server that's gone says it didn't answer",
    /^measure: the world server didn't answer \(.+\), so nothing was measured; try again in a moment$/.test(geomGone), geomGone);

  console.log("\nACT (main's WORLD_VERB)");
  // world_verb is removed (act takes the verbs; R 10-27), and a verb's arguments are the world's authority's to check
  // (shared/protocol/verb-spec.js validate, its refusals pinned in spec/refusal-codes.json); v1's
  // door-side shape refusals and closed verb list are gone, so there is nothing else here to check.
  const forwarded = await call("act", { verb: "fly_away", args: {} });
  check("act passes a verb it doesn't know on to the world, whose authority answers it",
    forwarded.isError !== true && JSON.stringify(agent.requests.at(-1)) === JSON.stringify(["fly_away", {}]), said(forwarded));
  const desc = TOOLS.find((t: any) => t.name === "act")!.description;
  check("...and act's description says the world's authority, not the door, answers", desc.includes("answered by the world's authority itself"));

  console.log("\nLIMITS AND POINTS (catch_up's and move's rules, on every tool)");
  // a non-number limit is the default, as catch_up's (never NaN, which the wire would carry as null)
  agent.worldDebug = async (o: unknown) => { agent.requests.push(["worldDebug", o]); return { events: [] }; };
  await call("world_history", { limit: "ten" }); const hl = (agent.requests.at(-1) as any)?.[1]?.limit;
  await call("world_debug", { limit: "ten" }); const dl = (agent.requests.at(-1) as any)?.[1]?.limit;
  check("world_history and world_debug read a non-number limit as their default (50, 30), never NaN", hl === 50 && dl === 30, JSON.stringify({ hl, dl }));
  delete agent.worldDebug;
  // a null coordinate in create's at is no value, as move's (Number(null) would be 0, the world's origin line)
  for (const at of [[null, 3], [1, null, 3]]) { const n = agent.requests.length; const r = await call("create", { model: "cup.glb", at });
    check(`create {at: ${JSON.stringify(at)}} is refused as not a point, and nothing is sent`, r.isError === true && /at is a point/.test(said(r)) && agent.requests.length === n, JSON.stringify({ said: said(r), sent: agent.requests.slice(n) })); }
  { agent.worldBlueprints = () => ({ ["ab".repeat(32)]: { name: "stool" } }); const n = agent.requests.length;
    const r = await call("create", { from: "sha256:ab", at: [null, 3] }); delete agent.worldBlueprints;
    check("create {from: <blueprint>, at: [null, 3]} is refused as not a point, and nothing is sent", r.isError === true && /at is a point/.test(said(r)) && agent.requests.length === n, JSON.stringify({ said: said(r), sent: agent.requests.slice(n) })); }

  console.log("\nSHOWN");
  check("a value left out reads nothing", shown(undefined) === "nothing");
  check("a string keeps its quotes, so it reads as a string", shown("5") === '"5"');
  check("numbers read as written, NaN included", shown(NaN) === "NaN" && shown(-1) === "-1");
  check("a BigInt and a cycle don't throw", shown(10n) === "10" && shown((() => { const o: any = {}; o.o = o; return o; })()) === "[object Object]");
  check("a long value is cut to 60 characters", shown("x".repeat(100)).length === 60 && shown("x".repeat(100)).endsWith("…"));
  const emoji = shown("😀".repeat(70));
  check("a cut never splits a character outside the BMP",
    Array.from(emoji).length === 60 && emoji.endsWith("😀…") && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(emoji), emoji);

  console.log("\nWHISPER");
  // whisper left with world chat's private channel here (TOOL_REMOVED), whatever EIDO_WHISPERS_ENABLED says.
  const whisper = await call("whisper", { to: "x", text: "y" });
  check("a whisper says why there is none, what speaks instead, and that nothing ran",
    whisper.isError === true && said(whisper) === "whisper was removed: world chat has no private channel (the maintainers' speech ruling: speech is logged, whisper stays disabled); say speaks aloud to everyone here — nothing ran", said(whisper));

  console.log("\nBODY_STATE");
  const reader = new BodyStateReader(worldBase);
  const standing = (extra: Record<string, unknown> = {}) => ({ p: [0, 0, 0], yaw: 0, speed: 0, clip: "idle", ...extra });
  const seen = (who: string, avatar: string, pose: unknown, extra: Record<string, unknown> = {}): any =>
    ({ who, avatar, generation: 1, self: false, connected: true, receivedAt: Date.now(), source: "unknown", pose, ...extra });
  const scene = (...bodies: any[]) => (id: string) => bodies.find((b) => b.who === id) ?? null;
  const ask = async (who: string, detail: unknown, observe: (id: string) => any, points?: unknown, windowMs: unknown = 0, r = reader): Promise<any> =>
    r.readWindow(who, detail as string, points, windowMs, observe);
  // a fresh observation each time it's read, so a slow run can't age it past BODY_STALE_MS
  const probe = (id: string) => id === "probe" ? seen("probe", "body.vrm", standing()) : null;
  check("window_ms out of range shows what was sent",
    (await ask("probe", "summary", probe, undefined, "1000")).error === `window_ms must be a whole number of milliseconds from 0 to 5000, so nothing was read; you sent "1000"`);
  const detailRefusal = `detail must be summary, bones, contacts or all, so nothing was read; you sent "everything"`;
  check("a detail it doesn't know shows what was sent, read once", (await ask("probe", "everything", probe)).error === detailRefusal);
  check("...and over a window", (await ask("probe", "everything", probe, undefined, 100)).error === detailRefusal);
  const pointsRefusal = "points must be a list of contact point names, as availablePoints has them, so nothing was read; ";
  const n = Object.keys(CONTACT_POINTS).length;
  check("points that aren't a list say what came", (await ask("probe", "contacts", probe, "hand_l")).error === pointsRefusal + 'you sent "hand_l"');
  const misnamed = await ask("probe", "contacts", probe, ["hand_l", "elbow_x"]);
  check("points names the entry that isn't a contact point, beside the names there are",
    misnamed.error === pointsRefusal + '"elbow_x" isn\'t one' && misnamed.availablePoints?.length === n, misnamed.error);
  check("...and a list longer than there are points says so",
    (await ask("probe", "contacts", probe, Array(n + 1).fill("hand_l"))).error === pointsRefusal + `it can name at most ${n}, and you sent ${n + 1}`);
  check("someone who isn't here is named, with where to look",
    (await ask("ghost", "summary", probe)).error === `nobody called "ghost" is here, so nothing was read; look lists who is present, and leaving who out reads your own body`);
  check("a body with no presence sample yet says calling again can work",
    (await ask("probe", "summary", scene(seen("probe", "body.vrm", null)))).error === "no presence sample has arrived for this body yet, so nothing of it was read; calling again in a moment can work");
  check("a position that isn't finite says it's their client's to mend",
    (await ask("probe", "summary", scene(seen("probe", "body.vrm", standing({ p: [NaN, 0, 0] }))))).error
      === "this body's published position or facing isn't a finite number, so nothing of it was read; it's in what its client publishes, so calling again changes nothing until that client publishes a usable one");
  check("...and so does a pose that isn't a map of bones, on someone else's body",
    (await ask("probe", "bones", scene(seen("probe", "body.vrm", standing({ pose: "kneel" }))))).error
      === "this body's published pose isn't a map of bones, so nothing of it was read; it's in what its client publishes, so calling again changes nothing until that client publishes a usable one");
  check("...but on your own body a position isn't sent anyone's way",
    (await ask("probe", "summary", scene(seen("probe", "body.vrm", standing({ p: [NaN, 0, 0] }), { self: true })))).error
      === "your published position or facing isn't a finite number, so nothing of your body was read");
  // the postures body_state's gate lets through, in the order the sentence gives them
  const evaluates = [...CLIP_SLOTS, "sitchair", ...SWIM_CLIPS].join(", ");
  const kneeling = await ask("probe", "contacts", scene(seen("probe", "body.vrm", standing({ clip: "kneel" }))));
  check("a posture it doesn't evaluate is named, beside the ones it does",
    kneeling.error === `probe's joints and contacts weren't read: the clip "kneel" isn't one body_state evaluates (it evaluates ${evaluates}, and ragdoll with published bones)`
      && kneeling.geometry?.reason === "posture_not_evaluated", kneeling.error);
  const ownKneeling = await ask("probe", "contacts", scene(seen("probe", "body.vrm", standing({ clip: "kneel" }), { self: true })));
  check("...and of your own body, as yours",
    ownKneeling.error === `your joints and contacts weren't read: the clip "kneel" isn't one body_state evaluates (it evaluates ${evaluates}, and ragdoll with published bones)`, ownKneeling.error);
  const downloadFailed = `the avatar's model couldn't be downloaded (the world server answered 404 for "missing.vrm")`;
  const missing = await ask("probe", "contacts", scene(seen("probe", "missing.vrm", standing())));
  check("a model that won't download says so, not that the posture isn't evaluated",
    missing.error === `probe's joints and contacts weren't read: ${downloadFailed}` && missing.detail === downloadFailed
      && missing.geometry?.reason === "posture_not_evaluated" && missing.clip === "idle", missing.error);
  const limpMissing = await ask("probe", "contacts", scene(seen("probe", "missing.vrm", standing({ clip: "ragdoll", pose: { hips: [0, 0, 0, 1] } }))));
  check("...and a limp body's says it too, as an error",
    limpMissing.error === `probe's joints and contacts weren't read: ${downloadFailed}` && limpMissing.geometry?.error === downloadFailed, JSON.stringify(limpMissing.error ?? null));
  const noHumanoid = await ask("probe", "contacts", scene(seen("probe", "flat.vrm", standing(), { self: true })));
  check("a model with no nodes or skeleton says calling again won't change that, of your own body",
    noHumanoid.error === "your joints and contacts weren't read: the avatar's model has no nodes or skeleton, so calling again won't change that", noHumanoid.error);
  check("a body whose avatar the world hasn't named says so",
    (await ask("probe", "contacts", scene(seen("probe", "", standing())))).error === "probe's joints and contacts weren't read: the world hasn't said which avatar this body wears");
  const loops = await ask("probe", "contacts", scene(seen("probe", "looped.vrm", standing())));
  check("a model whose bones loop says so, before anything is worked out from them",
    loops.error === "probe's joints and contacts weren't read: the avatar's model has a bone hierarchy that loops back on itself, so calling again won't change that", loops.error);
  const unanswered = await ask("probe", "contacts", probe, undefined, 0, new BodyStateReader(goneBase));
  check("a model the world server didn't answer for says it couldn't be downloaded, and why",
    /^probe's joints and contacts weren't read: the avatar's model couldn't be downloaded \(.+\)$/.test(unanswered.error ?? ""), unanswered.error);
  const fromSkeleton = ReachBody.fromSkeleton;
  (ReachBody as any).fromSkeleton = async () => null;   // as if this door's skeleton solver hadn't loaded
  const noSolver = await ask("probe", "contacts", probe, undefined, 0, new BodyStateReader(worldBase))
    .finally(() => { (ReachBody as any).fromSkeleton = fromSkeleton; });
  const unparsed = await ask("probe", "contacts", scene(seen("probe", "broken.vrm", standing())));
  check("a model file the parser can't read says so, with what the parser said",
    unparsed.error === "probe's joints and contacts weren't read: the avatar's model file couldn't be read as a model (not a GLB), so calling again won't change that", unparsed.error);
  const strolling = await ask("probe", "contacts", scene(seen("probe", "body.vrm", standing({ clip: "walk" }))));
  check("a posture whose clip can't be loaded says which, with the clip library's own words",
    strolling.error === "probe's joints and contacts weren't read: the walk animation couldn't be loaded (posture clip walk: HTTP 404)", strolling.error);
  const held = { leftHand: { t: { p: [0.3, 1.2, 0.3] } } }, bones = { hips: [0, 0, 0, 1] };
  let stroller = seen("stroller", "body.vrm", standing({ clip: "walk", reach: held, pose: bones }));
  // read() takes its first observation before its first await, so this posture changes while the skeleton loads
  const strolled = new BodyStateReader(worldBase).read("stroller", "contacts", undefined, (id: string) => id === "stroller" ? stroller : null);
  stroller = { ...stroller, pose: standing({ reach: held, pose: bones }) };
  const restood = await strolled;
  check("...and one whose posture changed while that clip failed to load gives the clip's cause, keeping the reading's reach and bones",
    restood.error === "stroller's joints and contacts weren't read: the walk animation couldn't be loaded (posture clip walk: HTTP 404)"
      && JSON.stringify(restood.reaches?.leftHand?.t?.p) === "[0.3,1.2,0.3]" && JSON.stringify(restood.publishedRotations) === JSON.stringify(bones),
    JSON.stringify({ error: restood.error, reaches: restood.reaches, publishedRotations: restood.publishedRotations }));
  // a swimmer is drawn over the idle clip, which this stand-in fetch refuses
  const swimFetch = globalThis.fetch;
  globalThis.fetch = (async (url: any, init?: any) => String(url).endsWith("/library/idle.vrma")
    ? new Response("no", { status: 404 }) : swimFetch(url, init)) as typeof fetch;
  const swimmer = await ask("probe", "contacts", scene(seen("probe", "body.vrm", standing({ clip: "swim" }))), undefined, 0, new BodyStateReader(worldBase))
    .finally(() => { globalThis.fetch = swimFetch; });
  check("a swimmer whose idle clip can't be loaded says it's the one a swimmer is drawn over",
    swimmer.error === "probe's joints and contacts weren't read: the idle animation a swimmer is drawn over couldn't be loaded (posture clip idle: HTTP 404)", swimmer.error);
  // a download that fails partway, after the server has answered
  const realFetch = globalThis.fetch;
  let sent = 0;   // the body's first bytes arrive, then the stream fails
  globalThis.fetch = (async (url: any, init?: any) => String(url).includes("/library/body.vrm")
    ? new Response(new ReadableStream({ pull(c) { if (sent++) c.error(new Error("the connection dropped")); else c.enqueue(new Uint8Array(16)); } }))
    : realFetch(url, init)) as typeof fetch;
  const cutShort = await ask("probe", "contacts", probe, undefined, 0, new BodyStateReader(worldBase)).finally(() => { globalThis.fetch = realFetch; });
  check("a model whose download fails partway says the download failed, and why",
    /^probe's joints and contacts weren't read: the avatar's model couldn't be downloaded \(.*the connection dropped.*\)$/.test(cutShort.error ?? ""), cutShort.error);
  const twoOnOne = await ask("probe", "bones", scene(seen("probe", "shared-neck.vrm", standing())));
  const near = (a: number[] | undefined, b: number[] | undefined) => !!a && !!b && a.every((v, i) => Math.abs(v - b[i]) < 1e-6);
  check("a model with two bones on one node keeps both, at one place",
    ["neck", "head"].every((n) => Object.hasOwn(twoOnOne.joints ?? {}, n)) && near(twoOnOne.joints?.neck?.position, twoOnOne.joints?.head?.position),
    JSON.stringify({ neck: twoOnOne.joints?.neck?.position, head: twoOnOne.joints?.head?.position }));
  const armless = await ask("probe", "contacts", scene(seen("probe", "one-armed.vrm", standing())));
  check("a contact point the rig can't place says why it can't",
    armless.contacts?.forearm_l?.reason === "this rig can't place it: it lacks the point's bone, or its bones don't form a body frame to place it in", JSON.stringify(armless.contacts?.forearm_l));
  check("a door whose skeleton solver didn't load says it can read no body, and who can help",
    noSolver.error === "probe's joints and contacts weren't read: this server couldn't load its skeleton solver, so it can evaluate no body, and calling again won't change that; if you need joints and contacts, ask whoever runs this server", noSolver.error);
  let turning = seen("turning", "body.vrm", standing());
  // read() takes its first observation before its first await, and its skeleton loads after this line runs
  const turned = new BodyStateReader(worldBase).read("turning", "contacts", undefined, (id: string) => id === "turning" ? turning : null);
  turning = { ...turning, pose: standing({ clip: "sit" }) };
  const turnedError = (await turned).error;
  check("a posture that changed while the skeleton loaded says calling again can get them",
    turnedError === `turning's joints and contacts weren't read: the clip changed from "idle" to "sit" while the skeleton loaded, so calling again can get them`, turnedError);
  let mine = seen("mine", "body.vrm", standing(), { self: true });
  const mineRead = new BodyStateReader(worldBase).read("mine", "contacts", undefined, (id: string) => id === "mine" ? mine : null);
  mine = { ...mine, pose: standing({ clip: "sit" }) };
  const mineError = (await mineRead).error;
  check("...and of your own body, as yours",
    mineError === `your joints and contacts weren't read: the clip changed from "idle" to "sit" while the skeleton loaded, so calling again can get them`, mineError);
  let kneeler = seen("kneeler", "body.vrm", standing());
  const knelt = new BodyStateReader(worldBase).read("kneeler", "contacts", undefined, (id: string) => id === "kneeler" ? kneeler : null);
  kneeler = { ...kneeler, pose: standing({ clip: "kneel" }) };
  const kneltError = (await knelt).error;
  check("a posture that became one it doesn't evaluate while the skeleton loaded is named, beside the ones it does",
    kneltError === `kneeler's joints and contacts weren't read: the clip "kneel" isn't one body_state evaluates (it evaluates ${evaluates}, and ragdoll with published bones)`, kneltError);
  const windowed: any = new BodyStateReader(worldBase);
  let pacer = seen("pacer", "body.vrm", standing());
  const oneRead = windowed.read.bind(windowed);
  let reads = 0;
  windowed.read = async (...args: any[]) => { const r = await oneRead(...args); if (++reads === 1) pacer = { ...pacer, generation: 2 }; return r; };
  const cut = await windowed.readWindow("pacer", "summary", undefined, 300, (id: string) => id === "pacer" ? pacer : null);
  check("a body that changed during the window says how far the measurement got",
    cut.error === "the body changed during the window (a new avatar or model, or a rejoin), so the measurement stopped after 1 sample; reading again measures it as it is now", cut.error);
  const twice: any = new BodyStateReader(worldBase);
  let strider = seen("strider", "body.vrm", standing());
  const readOnce = twice.read.bind(twice);
  let strides = 0;
  twice.read = async (...args: any[]) => { const r = await readOnce(...args); if (++strides === 2) strider = { ...strider, generation: 2 }; return r; };
  // the window stops at the third sample; its length only has to leave room for that
  const twoCut = await twice.readWindow("strider", "summary", undefined, 5000, (id: string) => id === "strider" ? strider : null);
  check("...after two samples, in the plural",
    twoCut.error === "the body changed during the window (a new avatar or model, or a rejoin), so the measurement stopped after 2 samples; reading again measures it as it is now", twoCut.error);
  const reacher = (who: string, reach: unknown, extra: Record<string, unknown> = {}) => seen(who, "body.vrm", standing({ reach }), extra);
  const facing = (who: string, avatar: string, extra: Record<string, unknown> = {}) => seen(who, avatar, standing({ p: [0, 0, 0.5], yaw: Math.PI, ...extra }));
  const towardAbsent = await ask("a", "all", scene(reacher("a", { rightHand: { t: { who: "b", point: "shoulder_l" } } })));
  check("a reach toward a body that isn't here says it isn't present",
    towardAbsent.reachEvaluation?.rightHand?.why === "b's body can't be read here now (it isn't present), so this reach can't be checked", JSON.stringify(towardAbsent.reachEvaluation));
  check("...and the reading points to reachEvaluation",
    towardAbsent.error === "some of a's held reaches couldn't be evaluated, so the joints and contacts here are incomplete; reachEvaluation says why for each limb", towardAbsent.error);
  const towardForearm = await ask("a", "all", scene(reacher("a", { rightHand: { t: { who: "b", point: "forearm_l" } } }), facing("b", "one-armed.vrm")));
  check("a point the target's rig lacks says this reach can't be solved, and where the points are",
    towardForearm.reachEvaluation?.rightHand?.why === `b's rig has no usable forearm_l, so this reach can't be solved; body_state {who: "b", detail: "contacts"} shows the points it has`, JSON.stringify(towardForearm.reachEvaluation));
  const towardFlat = await ask("a", "all", scene(reacher("a", { rightHand: { t: { who: "b", point: "shoulder_l" } } }), facing("b", "flat.vrm")));
  check("a reach toward a body whose model can't be read gives the model's reason, and no wait",
    towardFlat.reachEvaluation?.rightHand?.why === "b's body can't be read here, so this reach can't be checked: the avatar's model has no nodes or skeleton, so calling again won't change that", JSON.stringify(towardFlat.reachEvaluation));
  const towardKneeling = await ask("a", "all", scene(reacher("a", { rightHand: { t: { who: "b", point: "shoulder_l" } } }), facing("b", "body.vrm", { clip: "kneel" })));
  check("...and toward one in a posture body_state doesn't evaluate names the posture",
    towardKneeling.reachEvaluation?.rightHand?.why === `b's body can't be read here now (its clip "kneel" isn't one body_state evaluates), so this reach can't be checked`, JSON.stringify(towardKneeling.reachEvaluation));
  const towardLimp = await ask("a", "all", scene(reacher("a", { rightHand: { t: { who: "b", point: "shoulder_l" } } }), facing("b", "body.vrm", { clip: "ragdoll" })));
  check("...and toward a limp one with no published bones says that's what it needs",
    towardLimp.reachEvaluation?.rightHand?.why === "b's body can't be read here now (it's limp with no published bones, and body_state reads a limp body from its bones), so this reach can't be checked", JSON.stringify(towardLimp.reachEvaluation));
  const towardStale = await ask("a", "all", scene(reacher("a", { rightHand: { t: { who: "b", point: "shoulder_l" } } }),
    { ...facing("b", "body.vrm"), receivedAt: Date.now() - 10_000 }));
  check("...toward one whose reading is stale says so",
    towardStale.reachEvaluation?.rightHand?.why === "b's body can't be read here now (its reading is stale), so this reach can't be checked", JSON.stringify(towardStale.reachEvaluation));
  const towardUnreadable = await ask("a", "all", scene(reacher("a", { rightHand: { t: { who: "b", point: "shoulder_l" } } }), facing("b", "body.vrm", { pose: "kneel" })));
  check("...toward one whose published pose can't be read gives that as the reason",
    towardUnreadable.reachEvaluation?.rightHand?.why === "b's body can't be read here, so this reach can't be checked: this body's published pose isn't a map of bones, so nothing of it was read; it's in what its client publishes, so calling again changes nothing until that client publishes a usable one", JSON.stringify(towardUnreadable.reachEvaluation));
  const towardNowhere = await ask("a", "all", scene(reacher("a", { rightHand: { t: { who: "b", point: "shoulder_l" } } }), facing("b", "body.vrm", { p: [NaN, 0, 0.5] })));
  check("...toward one whose position isn't finite gives that",
    towardNowhere.reachEvaluation?.rightHand?.why === "b's body can't be read here, so this reach can't be checked: this body's published position or facing isn't a finite number, so nothing of it was read; it's in what its client publishes, so calling again changes nothing until that client publishes a usable one", JSON.stringify(towardNowhere.reachEvaluation));
  const seatless = "nothing of b's body was read, since their seat can't be placed: unknown id (not a thing, and not mounted)";
  const towardSeatless = await ask("a", "all", scene(reacher("a", { rightHand: { t: { who: "b", point: "shoulder_l" } } }), { ...facing("b", "body.vrm"), error: seatless }));
  check("...toward one whose seat can't be placed gives that",
    towardSeatless.reachEvaluation?.rightHand?.why === `b's body can't be read here, so this reach can't be checked: ${seatless}`, JSON.stringify(towardSeatless.reachEvaluation));
  const towardSampleless = await ask("a", "all", scene(reacher("a", { rightHand: { t: { who: "b", point: "shoulder_l" } } }), { ...facing("b", "body.vrm"), pose: null }));
  check("...toward one with no sample yet says so",
    towardSampleless.reachEvaluation?.rightHand?.why === "b's body can't be read here, so this reach can't be checked: no presence sample has arrived for this body yet, so nothing of it was read; calling again in a moment can work", JSON.stringify(towardSampleless.reachEvaluation));
  // read() takes every body's first observation before its first await, so this one's first sample arrives while the skeletons load
  const arriving = new Map<string, any>([["a", reacher("a", { rightHand: { t: { who: "b", point: "shoulder_l" } } })], ["b", { ...facing("b", "body.vrm"), pose: null }]]);
  const arrival = new BodyStateReader(worldBase).read("a", "all", undefined, (id: string) => arriving.get(id) ?? null);
  arriving.set("b", facing("b", "body.vrm"));
  const arrived = await arrival;
  check("...but a target whose first sample arrives while the skeletons load is read with it",
    arrived.reachEvaluation?.rightHand?.ok === true, JSON.stringify(arrived.reachEvaluation));
  // ...as do a limp body's first bones, and a first sample in another posture than the idle one it loaded as
  const arrivals = new Map<string, any>([["a", reacher("a", { rightHand: { t: { who: "b", point: "shoulder_l" } }, leftHand: { t: { who: "c", point: "shoulder_l" } } })],
    ["b", facing("b", "body.vrm", { clip: "ragdoll" })], ["c", { ...facing("c", "body.vrm"), pose: null }]]);
  const arriving2 = new BodyStateReader(worldBase).read("a", "all", undefined, (id: string) => arrivals.get(id) ?? null);
  arrivals.set("b", facing("b", "body.vrm", { clip: "ragdoll", pose: { hips: [0, 0, 0, 1] } }));
  arrivals.set("c", facing("c", "body.vrm", { clip: "walk" }));
  const arrived2 = await arriving2;
  check("...and a limp target whose bones arrive while the skeletons load is read with them",
    arrived2.reachEvaluation?.rightHand?.ok === true, JSON.stringify(arrived2.reachEvaluation));
  check("...but one whose first sample comes in another posture says it changed",
    arrived2.reachEvaluation?.leftHand?.why === "c's body can't be read here now (it changed while its skeleton loaded), so this reach can't be checked", JSON.stringify(arrived2.reachEvaluation));
  // read() takes every body's first observation before its first await, so these change while the skeletons load
  const moving = new Map<string, any>([["a", reacher("a", { rightHand: { t: { who: "b", point: "shoulder_l" } }, leftHand: { t: { who: "d", point: "shoulder_l" } },
      rightFoot: { t: { who: "i", point: "shoulder_l" } }, leftFoot: { t: { who: "n", point: "shoulder_l" } } })],
    ["b", facing("b", "body.vrm")], ["d", facing("d", "body.vrm")], ["i", facing("i", "flat.vrm")], ["n", facing("n", "body.vrm", { clip: "walk" })]]);
  const whileLoading = new BodyStateReader(worldBase).read("a", "all", undefined, (id: string) => moving.get(id) ?? null);
  moving.delete("b"); moving.set("d", { ...moving.get("d"), generation: 2 }); moving.delete("i");
  const changing = await whileLoading;
  check("...toward one that left while the skeletons loaded says so",
    changing.reachEvaluation?.rightHand?.why === "b's body can't be read here now (it left), so this reach can't be checked", JSON.stringify(changing.reachEvaluation));
  check("...and toward one that changed while they loaded says that",
    changing.reachEvaluation?.leftHand?.why === "d's body can't be read here now (it changed while its skeleton loaded), so this reach can't be checked", JSON.stringify(changing.reachEvaluation));
  check("...and toward one whose load failed, and that left, says it left rather than what its model's load said",
    changing.reachEvaluation?.rightFoot?.why === "i's body can't be read here now (it left), so this reach can't be checked", JSON.stringify(changing.reachEvaluation?.rightFoot));
  check("...while one whose clip couldn't be loaded, and that stayed as it was, gives the clip's reason",
    changing.reachEvaluation?.leftFoot?.why === "n's body can't be read here, so this reach can't be checked: the walk animation couldn't be loaded (posture clip walk: HTTP 404)", JSON.stringify(changing.reachEvaluation?.leftFoot));
  // ...and the rest of what can change then: the model, the clip, a posture body_state doesn't evaluate, and a body whose load failed
  const shifting = new Map<string, any>([["a", reacher("a", { rightHand: { t: { who: "e", point: "shoulder_l" } }, leftHand: { t: { who: "f", point: "shoulder_l" } },
      rightFoot: { t: { who: "g", point: "shoulder_l" } }, leftFoot: { t: { who: "h", point: "shoulder_l" } } })],
    ["e", facing("e", "body.vrm")], ["f", facing("f", "body.vrm")], ["g", facing("g", "body.vrm")], ["h", facing("h", "flat.vrm")]]);
  const whileShifting = new BodyStateReader(worldBase).read("a", "all", undefined, (id: string) => shifting.get(id) ?? null);
  shifting.set("e", facing("e", "one-armed.vrm")); shifting.set("f", facing("f", "body.vrm", { clip: "walk" }));
  shifting.set("g", facing("g", "body.vrm", { clip: "kneel" })); shifting.set("h", { ...facing("h", "body.vrm"), generation: 2 });
  const shifted = await whileShifting;
  const changedWhy = (who: string) => `${who}'s body can't be read here now (it changed while its skeleton loaded), so this reach can't be checked`;
  check("...toward one whose model changed then says it changed", shifted.reachEvaluation?.rightHand?.why === changedWhy("e"), JSON.stringify(shifted.reachEvaluation?.rightHand));
  check("...and one whose posture did", shifted.reachEvaluation?.leftHand?.why === changedWhy("f"), JSON.stringify(shifted.reachEvaluation?.leftHand));
  check("...but one now in a posture body_state doesn't evaluate names that posture",
    shifted.reachEvaluation?.rightFoot?.why === `g's body can't be read here now (its clip "kneel" isn't one body_state evaluates), so this reach can't be checked`, JSON.stringify(shifted.reachEvaluation?.rightFoot));
  check("...and one whose load failed, and that changed, says it changed rather than what its old model said",
    shifted.reachEvaluation?.leftFoot?.why === changedWhy("h"), JSON.stringify(shifted.reachEvaluation?.leftFoot));
  // a failed load's cause gives way to a change in the model alone, the generation alone, or the clip alone
  const refailing = new Map<string, any>([["a", reacher("a", { rightHand: { t: { who: "j", point: "shoulder_l" } }, leftHand: { t: { who: "k", point: "shoulder_l" } },
      rightFoot: { t: { who: "l", point: "shoulder_l" } }, leftFoot: { t: { who: "m", point: "shoulder_l" } } })],
    ["j", facing("j", "flat.vrm")], ["k", facing("k", "flat.vrm")], ["l", facing("l", "body.vrm", { clip: "walk" })], ["m", facing("m", "body.vrm", { clip: "walk" })]]);
  const whileRefailing = new BodyStateReader(worldBase).read("a", "all", undefined, (id: string) => refailing.get(id) ?? null);
  refailing.set("j", facing("j", "body.vrm")); refailing.set("k", { ...facing("k", "flat.vrm"), generation: 2 }); refailing.set("l", facing("l", "body.vrm"));
  refailing.set("m", facing("m", "body.vrm", { clip: "kneel" }));
  const refailed = await whileRefailing;
  check("...as one whose model changed after its load failed", refailed.reachEvaluation?.rightHand?.why === changedWhy("j"), JSON.stringify(refailed.reachEvaluation?.rightHand));
  check("...or whose generation did", refailed.reachEvaluation?.leftHand?.why === changedWhy("k"), JSON.stringify(refailed.reachEvaluation?.leftHand));
  check("...or whose clip did, after its clip couldn't be loaded", refailed.reachEvaluation?.rightFoot?.why === changedWhy("l"), JSON.stringify(refailed.reachEvaluation?.rightFoot));
  check("...but one that moved to a posture body_state doesn't evaluate names that posture",
    refailed.reachEvaluation?.leftFoot?.why === `m's body can't be read here now (its clip "kneel" isn't one body_state evaluates), so this reach can't be checked`, JSON.stringify(refailed.reachEvaluation?.leftFoot));
  // A body with no sample loads as idle, so a first idle sample leaves its failed load's cause standing; a sample that
  // goes away during a failed load is a change, not a posture body_state doesn't evaluate.
  const unsampled = new Map<string, any>([["a", reacher("a", { rightHand: { t: { who: "q", point: "shoulder_l" } }, leftHand: { t: { who: "r", point: "shoulder_l" } } })],
    ["q", seen("q", "flat.vrm", null)], ["r", facing("r", "flat.vrm", { clip: "walk" })]]);
  const whileUnsampled = new BodyStateReader(worldBase).read("a", "all", undefined, (id: string) => unsampled.get(id) ?? null);
  unsampled.set("q", facing("q", "flat.vrm")); unsampled.set("r", { ...facing("r", "flat.vrm", { clip: "walk" }), pose: null });
  const sampled = await whileUnsampled;
  check("...but one with no sample whose first one comes idle keeps its load's cause",
    sampled.reachEvaluation?.rightHand?.why === "q's body can't be read here, so this reach can't be checked: the avatar's model has no nodes or skeleton, so calling again won't change that",
    JSON.stringify(sampled.reachEvaluation?.rightHand));
  check("...and one whose sample went away says it changed, not that its posture isn't one body_state evaluates",
    sampled.reachEvaluation?.leftHand?.why === changedWhy("r"), JSON.stringify(sampled.reachEvaluation?.leftHand));
  const longId = "p".repeat(64);
  const towardLong = await ask("a", "all", scene(reacher("a", { rightHand: { t: { who: longId, point: "forearm_l" } } }), facing(longId, "one-armed.vrm")));
  check("a copyable body_state call keeps a long participant id whole",
    towardLong.reachEvaluation?.rightHand?.why?.includes(`body_state {who: "${longId}", detail: "contacts"}`), JSON.stringify(towardLong.reachEvaluation));
  const inFrame = await ask("a", "all", scene(reacher("a", { rightHand: { t: { p: [0, 1, 0.3], space: "b" } } }, { self: true }),
    seen("b", "body.vrm", standing(), { receivedAt: Date.now() - 10_000 })));
  check("a point in a stale body's frame says it has no current reading",
    inFrame.reachEvaluation?.rightHand?.why === "b's body has no current reading on this server, so a point in their frame can't be placed now", JSON.stringify(inFrame.reachEvaluation));
  const inUnreadFrame = await ask("a", "all", scene(reacher("a", { rightHand: { t: { p: [0, 1, 0.3], space: "b" } } }, { self: true }),
    seen("b", "body.vrm", standing({ pose: "kneel" }))));
  check("...but a point in the frame of one whose reading can't be read gives that reason, with no wait",
    inUnreadFrame.reachEvaluation?.rightHand?.why === "b's body can't be read here, so a point in their frame can't be placed: this body's published pose isn't a map of bones, so nothing of it was read; it's in what its client publishes, so calling again changes nothing until that client publishes a usable one", JSON.stringify(inUnreadFrame.reachEvaluation));
  check("...and reading your own body says reach {release: true} releases one",
    inFrame.error === "some of your held reaches couldn't be evaluated, so the joints and contacts here are incomplete; reachEvaluation says why for each limb, and reach {release: true, limb} releases one", inFrame.error);
  const chainless = await ask("c", "all", scene(seen("c", "one-armed.vrm", standing({ reach: { leftHand: { t: { p: [0.3, 1.2, 0.3] } } } }))));
  check("a limb the rig can't move says another limb may",
    /^this body's rig has no measurable leftHand chain \(.+\), so the solver can't move this limb; another limb may have one$/.test(chainless.reachEvaluation?.leftHand?.why ?? ""), JSON.stringify(chainless.reachEvaluation));
  const loop = await ask("a", "all", scene(reacher("a", { rightHand: { t: { who: "b", point: "hand_l" } } }),
    facing("b", "body.vrm", { reach: { leftHand: { t: { who: "c", point: "hand_r" } } } }), reacher("c", { rightHand: { t: { who: "a", point: "hand_r" } } })));
  check("a loop of reaches keeps its code in body_state", loop.reachEvaluation?.rightHand?.why === "cyclic-reach", JSON.stringify(loop.reachEvaluation));
  // a chain of reaches, each body reaching for the next, 66 bodies long
  const chain = Array.from({ length: 66 }, (_, i) => reacher(`l${i}`, i < 65 ? { rightHand: { t: { who: `l${i + 1}`, point: "shoulder_l" } } } : undefined));
  const linked = await ask("l0", "contacts", scene(...chain));
  check("reaches that link more than 64 bodies say one reading follows at most 64",
    linked.error === "l0's joints and contacts weren't read: the reaches around this body link more than 64 bodies, and one reading follows at most 64", linked.error);
  const rider: any = new WorldAgent({ url: noWorldUrl(), name: "rider", world: "w" });
  rider.selfObservedAt = Date.now();
  rider.mounts.set("rider", { to: "nowhere", slot: "seat" });
  const unseated = await rider.bodyState("rider");
  check("your seat that can't be placed says vacate gets you off it, once this body has rejoined",
    unseated.error === `nothing of your body was read, since your seat can't be placed: unknown id (not a thing, and not mounted); vacate gets you off it (vacate {escape: true} if the seat holds you) once this body has rejoined the world`, unseated.error);
  rider.joined = true;
  const seatedJoined = await rider.bodyState("rider");
  rider.joined = false;
  check("...and while it's joined, that vacate gets you off it",
    seatedJoined.error === `nothing of your body was read, since your seat can't be placed: unknown id (not a thing, and not mounted); vacate gets you off it (vacate {escape: true} if the seat holds you)`, seatedJoined.error);
  rider.people.set("perch", { id: "perch", avatar: "body.vrm", pose: standing(), agent: false, observedAt: Date.now(), bodyGeneration: 1 });
  rider.mounts.set("perch", { to: "nowhere", slot: "seat" });
  const perched = await rider.bodyState("perch");
  check("...and someone else's says only that nothing was read",
    perched.error === "nothing of perch's body was read, since their seat can't be placed: unknown id (not a thing, and not mounted)", perched.error);
  rider.close();
  { const fake = Bun.serve({ port: 0, fetch: (req, s) => (s.upgrade(req) ? undefined : new Response("ws only", { status: 400 })),
      websocket: { message(ws) { ws.send(JSON.stringify({ type: "warned", by: "fern", reason: "mind the language" })); } } });
    const moss: any = new WorldAgent({ url: `ws://127.0.0.1:${fake.port}/ws`, name: "moss", world: "w" });
    moss.connect().catch(() => {});
    const warned = await tryUntil("the warning reaches the inbox", () => moss.inbox.some((i: any) => `${i.who} ${i.text}` === "fern warned you: mind the language"), { ms: 3000 });
    moss.close(); fake.stop(true);
    check("a moderator's warning reaches an agent's inbox, by whom and why", !!warned, JSON.stringify(moss.inbox)); }

  console.log("\nREACH");
  check("reach with no target shows the forms",
    said(await call("reach", {})) === "reach needs a target, so nothing was reached: point for a contact point on your own body, who and point for one on someone else's, or x, y and z as numbers for a point (space 'world' by default, 'self' for your own frame, or a participant id for theirs)");
  const halfPoint = said(await call("reach", { x: "1", y: 2 }));
  check("...and a point it couldn't use shows what came", /, or x, y and z as numbers for a point .*; you sent x "1", y 2, z nothing$/.test(halfPoint), halfPoint);
  const pointless = said(await call("reach", { who: "bo" }));
  check("reaching for someone without a point shows the call",
    /^reaching for someone needs point too, the contact point on them, so nothing was reached: reach \{who: "bo", point: "shoulder_l"\}; the points are hand_l, /.test(pointless), pointless);
  const longWho = said(await call("reach", { who: "q".repeat(64) }));
  check("...with a long participant id kept whole in it",
    longWho.includes(`reach {who: "${"q".repeat(64)}", point: "shoulder_l"}`), longWho);
  const elbow = said(await call("reach", { point: "elbow_x" }));
  check("a contact point that isn't one is named, with the ones there are",
    /^there's no contact point called "elbow_x", so nothing was reached; the points are hand_l, /.test(elbow), elbow);
  const hand: any = new WorldAgent({ url: noWorldUrl(), name: "hand", world: "w" });
  hand.reaching.reachBodies.set(hand.avatar, null);   // its own model didn't load
  check("an unknown limb is named, with the ones there are",
    (await hand.reach("tentacle", { p: [0, 1, 0] })).text === `there's no limb called "tentacle", so nothing was reached; limb takes leftHand, rightHand, leftFoot or rightFoot`);
  check("...and releasing it says nothing was released",
    hand.releaseReach("tentacle").text === `there's no limb called "tentacle", so nothing was released; limb takes leftHand, rightHand, leftFoot or rightFoot`);
  const unusable = (await hand.reach("rightHand", { who: "", point: "x" })).text;
  check("a target reach can't use says nothing was reached, and shows both forms",
    /^reach couldn't use that target, so nothing was reached: pass \{who, point\}/.test(unusable), unusable);
  const own = (await hand.reach("rightHand", { who: "hand", point: "head_top" })).text;
  check("a reach this server can't check says whose body couldn't be set up: your own",
    own === "right hand reaching toward your head_top — streamed, but unverified: your body couldn't be set up on this server (its model, or the server's skeleton solver, didn't load), so it can't check this reach", own);
  const towardPoint = (await hand.reach("leftHand", { p: [0, 1, 0.3] })).text;
  check("...as the reacher, toward a point",
    /— streamed, but unverified: your body couldn't be set up on this server \(its model, or the server's skeleton solver, didn't load\), so it can't check this reach$/.test(towardPoint), towardPoint);
  hand.people.set("bo", { id: "bo", avatar: "bo.vrm", pose: standing({ p: [0, 0, 0.5] }) });
  hand.reaching.reachBodies.set("bo.vrm", null);
  const theirs = (await hand.reach("leftHand", { who: "bo", point: "shoulder_l" })).text;
  check("...or someone else's",
    theirs === "left hand reaching toward bo's shoulder_l — streamed, but unverified: bo's body couldn't be set up on this server (its model, or the server's skeleton solver, didn't load), so it can't check this reach", theirs);
  const looped = { t: { who: "bo", point: "hand_l" } };
  hand.joined = true;
  hand.reaching.reachReading = { reaches: { rightHand: looped }, reachEvaluation: { rightHand: { ok: false, why: "cyclic-reach", reached: false } } };
  const verdict = hand.reaching.solveReachEntry("rightHand", looped);
  check("a loop of reaches is said in words in reach's reply",
    verdict.err === "it depends on a loop of reaches (limbs reaching for limbs that reach back), so it can't be solved until a limb in the loop lets go", JSON.stringify(verdict));
  const elsewhere = { t: { who: "bo", point: "shoulder_l" } };
  const notHere = "bo's body can't be read here now (it isn't present), so this reach can't be checked";
  hand.reaching.reachReading = { reaches: { leftHand: elsewhere }, reachEvaluation: { leftHand: { ok: false, why: notHere, reached: false } } };
  const passed = hand.reaching.solveReachEntry("leftHand", elsewhere);
  check("...and any other reason body_state gives comes through as it is", passed.err === notHere, JSON.stringify(passed));
  hand.joined = false;
  hand.close();

  console.log("\nTHE BODY");
  const bodies: any[] = [];
  const ag: any = new WorldAgent({ url: noWorldUrl(), name: "nj", world: "w" });
  bodies.push(ag);
  const thrown = (fn: () => unknown) => { try { fn(); return ""; } catch (e) { return (e as Error).message; } };
  // A send that goes out over the body's own connection (main's verb(); here every world verb is
  // request(), answered by the authority, so a body-side send such as animate stands in).
  const send = (a: any) => () => a.animate({ dur: 1, tracks: {} });
  const between = thrown(send(ag));
  check("a verb sent between connections says the body rejoins once the world answers",
    between === "this body is reconnecting to the world, so nothing was sent; it rejoins on its own once the world answers, so try again shortly", between);
  ag.close();
  const ended = thrown(send(ag));
  check("a verb sent after the body is closed says calling again won't help",
    /has ended for good .* so nothing was sent, and calling again won't change that$/.test(ended), ended);
  const endedMod = thrown(() => ag.sendMod("world-bans"));
  check("...and so does a moderation message", /has ended for good/.test(endedMod), endedMod);

  const pilot: any = new WorldAgent({ url: noWorldUrl(), name: "pilot", world: "w" });
  bodies.push(pilot);
  const wingBones = ["Hip", "Spine02", "Head", "L_Wing_Upper", "L_Wing_Upper_1", "R_Wing_Upper", "R_Wing_Upper_1", "L_Wing_Lower", "R_Wing_Lower"];
  const winged = (a: any) => { a.bodyBoneNames = wingBones; a.loadBodyBones = async () => wingBones; a.myRights = { role: "builder", fly: true }; return a; };
  winged(pilot);
  pilot.wingsFolded = true;
  // The acts answer { ok, text }; these checks read the words.
  const folded = await pilot.takeOff();
  check("take-off with folded wings says how to open them",
    !folded.ok && folded.text === 'still standing — your wings are folded; open them first (anim {stop: "wings-folded"})', JSON.stringify(folded));
  pilot.wingsFolded = false;
  const up = (await pilot.takeOff()).text;
  const stay = (await pilot.foldWings(true)).text;
  check("a refused fold doesn't repeat the wings' state before the reason",
    /^took off/.test(up) && /^wings stay as they are — \S/.test(stay) && !/wings stay (open|limp|folded) —/.test(stay), `${up} / ${stay}`);
  const status = pilot.flightStatus();
  check("flight_status gives the wings' state the fold's sentence leaves out", /\bwings OPEN\b/.test(status), status);
  // Main's grounded withdrawal came from a grant entry in the log (applyEntry); here the world sends its
  // rights folded (your-rights, acceptEffectiveRights) and a withdrawal only speaks while aloft, checked below.
  pilot.flight = { ...pilot.flight, phase: "GROUND", wings: "LIMP" };
  const limp = (await pilot.foldWings(true)).text;
  check("a fold refused for limp wings doesn't name the state twice",
    /^wings stay as they are — /.test(limp) && !/^wings stay limp/.test(limp), limp);
  const aloft: any = winged(new WorldAgent({ url: noWorldUrl(), name: "aloft", world: "w" }));
  bodies.push(aloft);
  await aloft.takeOff();
  aloft.flying.acceptEffectiveRights({ role: "builder", fly: false }, "world");
  const fall = aloft.inbox.at(-1);
  check("a withdrawal while aloft says the body is coming down, and how to fly again",
    `* ${fall?.who} ${fall?.text}` === "* world withdrew your flight while you were aloft, so you're coming down under the falling-leaf reflex; you can fly again once the world's owner grants it",
    JSON.stringify(fall));

  console.log("\nTHE CONNECTION");

  // A stand-in world on a WebSocket: each body's name picks how the join is answered.
  // A join's snapshot carries the authority's cut of the world here (replica.adopt): an empty world's.
  const snapshot = (extra: Record<string, unknown> = {}) => JSON.stringify({ type: "snapshot", state: null, entries: [], present: [],
    dialect: "eidoverse-log", v: 4, state: wireState(emptyState()), seq: 0, world: "w", ...extra });
  const joins = new Map<string, number>();
  const heldSockets = new Map<string, any>();
  const answers: Record<string, (ws: any, n: number) => void> = {
    kicked: (ws) => { ws.send(snapshot()); heldSockets.set("kicked", ws); },
    denied: (ws) => ws.close(4005, "refused"),
    "taken-over": (ws) => { ws.send(snapshot()); heldSockets.set("taken-over", ws); },
    // a refusal's close says whether it is final (agent.ts onclose: a 4005 that isn't "full" is)
    "refused-silently": (ws) => { ws.send(JSON.stringify({ type: "error" })); ws.close(4005, "refused"); },
    "refused-blank": (ws) => { ws.send(JSON.stringify({ type: "error", error: "" })); ws.close(4005, "refused"); },
    "refused-in-words": (ws) => { ws.send(JSON.stringify({ type: "error", error: "you are banned from this world." })); ws.close(4005, "refused"); },
    late: (ws) => heldSockets.set("late", ws),
    dropped: (ws, n) => { if (n === 1) ws.send(snapshot()); heldSockets.set("dropped", ws); },
    grounded: (ws) => ws.send(snapshot({ yourRights: { role: "builder", fly: false } })),
    // a ban refused before the join (no until): its words, then moderation's close (G2-058)
    "banned-at-join": (ws) => { ws.send(JSON.stringify({ type: "error", error: "you are banned from this world." })); ws.close(4006, "banned"); },
    // a moderator's warning, after the join (G3-070)
    warned: (ws) => { ws.send(snapshot()); setTimeout(() => ws.send(JSON.stringify({ type: "warned", by: "Mod", reason: "mind the language" })), 100); },
    "warned-blank": (ws) => { ws.send(snapshot()); setTimeout(() => ws.send(JSON.stringify({ type: "warned", by: "Mod", reason: "" })), 100); },
    full: (ws) => ws.close(4005, "full"),
  };
  const wsWorld = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(req, server) { return server.upgrade(req) ? undefined : new Response("no", { status: 404 }); },
    websocket: {
      message(ws, data) {
        const m = JSON.parse(String(data));
        if (m.type !== "join") return;
        const n = (joins.get(m.id) ?? 0) + 1;
        joins.set(m.id, n);
        answers[m.id]?.(ws, n);
      },
    },
  });
  const wsUrl = `ws://127.0.0.1:${wsWorld.port}/ws`;
  const body = (name: string) => { const a: any = new WorldAgent({ name, world: "w", url: wsUrl }); bodies.push(a); return a; };
  const outcome = (p: Promise<unknown>) => p.then(() => "joined", (e: Error) => e.message);
  // The two that wait out a join's timeout start first and are checked last.
  const late = body("late"), dropped = body("dropped");
  const lateJoin = outcome(late.connect());
  dropped.redial.next = () => 50;
  const dropConnect = dropped.connect.bind(dropped); let rejoin: Promise<string> | null = null;
  dropped.connect = () => { const p = dropConnect(); if (joins.get("dropped")) rejoin = outcome(p); return p; };
  const droppedJoin = outcome(dropped.connect());
  for (const [name, want] of [
    ["refused-silently", "the world refused the join without giving a reason"],
    ["refused-blank", "the world refused the join without giving a reason"],
    ["refused-in-words", "the world refused the join: you are banned from this world"],
  ]) {
    const a = body(name);
    const got = await outcome(a.connect());
    check(`a join the world refuses says so, in its words if it gave any (${name})`, got === want && a.closed === true, got);
  }
  {
    // G2-058: a 4006 close before the join answers the join with moderation's words at once, not at the 8 s timer
    const t0 = Date.now(), a = body("banned-at-join");
    const got = await outcome(a.connect()), took = Date.now() - t0;
    check("a join refused by moderation (4006, no until) is answered at once, in the world's words (G2-058)",
      got === "the world refused the join: you are banned from this world" && took < 3000 && a.closed === true, `${got} after ${took} ms, closed ${a.closed}`);
  }
  {
    // G3-070: a moderator's warning reaches the agent: in the inbox, for its next look
    const a = body("warned");
    await outcome(a.connect());
    const w = await tryUntil("the warning lands in the inbox", () => a.inbox.find((m: any) => /warned you/.test(m.text ?? "")), { ms: 3000 }).catch(() => null);
    check("a moderator's warning lands in the agent's inbox, saying who warned it and why (G3-070)",
      `* ${w?.who} ${w?.text}` === "* Mod warned you: mind the language", JSON.stringify(w ?? a.inbox));
    const b = body("warned-blank");
    await outcome(b.connect());
    const wb = await tryUntil("the blank warning lands in the inbox", () => b.inbox.find((m: any) => /warned you/.test(m.text ?? "")), { ms: 3000 }).catch(() => null);
    check("...and one given no reason says only that it warned you", `* ${wb?.who} ${wb?.text}` === "* Mod warned you", JSON.stringify(wb ?? b.inbox));
  }
  {
    // G2-057: a full world's rejection keeps the world's words apart from the body's own "trying again" clause, so a door
    // that closes the body on it (travel) can say the words without promising a wait it is ending
    const a = body("full");
    const err: any = await a.connect().then(() => null, (e: unknown) => e);
    a.close();
    check("a full world's rejection says the body tries again while kept, and carries the world's words alone (G2-057)",
      /trying again by itself while this body is kept open/.test(err?.message ?? "") && err?.refusal === "the world is full", `${err?.message} / refusal ${JSON.stringify(err?.refusal)}`);
  }
  const kicked = body("kicked");
  const kickedJoin = await outcome(kicked.connect());
  heldSockets.get("kicked").close(4006, "kicked");
  await tryUntil("the kicked body has closed", () => kicked.closed, { ms: 3000 });
  const afterKick = thrown(send(kicked));
  check("a body the world removes (4006) has ended for good, and calling again won't help",
    kickedJoin === "joined" && kicked.closed === true && /has ended for good .* calling again won't change that$/.test(afterKick), `${kickedJoin} / ${afterKick}`);
  const denied = body("denied");
  denied.connect().catch(() => {});
  await tryUntil("the denied body has closed", () => denied.closed, { ms: 3000 });
  const afterDenial = thrown(send(denied));
  check("a body whose join the world refuses (4005) has ended for good too",
    denied.closed === true && /has ended for good .* calling again won't change that$/.test(afterDenial), afterDenial);
  const taken = body("taken-over");
  let redials = 0; taken.redial.next = () => { redials++; return 50; };
  const takenJoin = await outcome(taken.connect());
  heldSockets.get("taken-over").close(4002, "session takeover");
  await tryUntil("the taken-over body has closed", () => taken.closed, { ms: 3000 });
  check("a body a newer session of its identity takes over (4002) stays down: it doesn't dial again and take that one over",
    takenJoin === "joined" && taken.closed === true && redials === 0 && joins.get("taken-over") === 1, `${takenJoin}, closed ${taken.closed}, redials ${redials}, joins ${joins.get("taken-over")}`);
  const grounded = winged(body("grounded"));
  await grounded.takeOff();
  const groundedJoin = await outcome(grounded.connect());
  const groundedNotice = grounded.inbox.at(-1);
  check("rights withdrawn in a snapshot read as the world's act",
    groundedJoin === "joined" && `* ${groundedNotice?.who} ${groundedNotice?.text}`.startsWith("* world withdrew your flight while you were aloft"), `${groundedJoin} / ${JSON.stringify(groundedNotice)}`);
  check("a join the world answers is a join", await droppedJoin === "joined");
  heldSockets.get("dropped").close(1001, "restarting");
  await tryUntil("the dropped body has left the world", () => !dropped.joined, { ms: 3000 });
  const reconnecting = thrown(send(dropped));
  check("a body whose connection dropped says it's reconnecting",
    /^this body is reconnecting to the world, so nothing was sent; it rejoins on its own once the world answers/.test(reconnecting), reconnecting);
  const lateOutcome = await lateJoin;
  check("a join the world doesn't answer within 8 seconds says so", lateOutcome === "the world didn't answer the join within 8 seconds", lateOutcome);
  heldSockets.get("late").send(snapshot());
  check("...and the world's late answer still joins the body", !!(await tryUntil("the late answer joins the body", () => late.joined, { ms: 4000 })));
  await tryUntil("the dropped body dials again", () => rejoin !== null, { ms: 3000 });
  const rejoinOutcome = await rejoin;
  heldSockets.get("dropped").send(snapshot());
  check("a reconnecting body rejoins on its own once the world answers, though its own join timed out first",
    rejoinOutcome === "the world didn't answer the join within 8 seconds" && !!(await tryUntil("the dropped body rejoins on its own", () => dropped.joined, { ms: 4000 })) && joins.get("dropped") === 2 && thrown(send(dropped)) === "",
    `rejoin ${rejoinOutcome}, joined ${dropped.joined}, joins ${joins.get("dropped")}`);
  for (const a of bodies) a.close();
  wsWorld.stop(true);
} finally {
  world.stop(true);
}
// decision table row 12: main's /upload?as=script is a 415 that names upload {text}, not "not a GLB container"
{ const { handleUpload } = await import("../../server/upload.ts");
  const u = new URL("http://127.0.0.1/upload?as=script");
  const r = await handleUpload(new Request(u, { method: "POST", body: "export default {}" }), u, { requestIP: () => ({ address: "127.0.0.1" }) });
  const t = await r.text();
  check("/upload?as=script is refused 415, naming the upload {text} request that stores a script now", r.status === 415 && /upload \{text\}/.test(t) && /act \{verb: "upload"/.test(t) && !/GLB/.test(t), `${r.status} ${t}`); }
// on a JOIN_TOKEN server /upload takes the key as an Authorization Bearer header (RFC 6750), as the read
// door does; ?token= still works. as=script answers 415 right after the door, so 415 = let in, 401 = refused at the door.
{ const { spawnSync } = await import("node:child_process");
  const src = `const { handleUpload } = await import(${JSON.stringify(new URL("../../server/upload.ts", import.meta.url).href)});   // a file URL: a pathname is "/D:/…" on Windows
    const go = async (q, h, ip) => { const u = new URL("http://127.0.0.1/upload?as=script" + q); return (await handleUpload(new Request(u, { method: "POST", body: "x", headers: h }), u, { requestIP: () => ({ address: ip }) })).status; };
    console.log(JSON.stringify({ bearer: await go("", { authorization: "Bearer up-door" }, "10.0.0.1"), query: await go("&token=up-door", {}, "10.0.0.2"),
      wrong: await go("", { authorization: "Bearer nope" }, "10.0.0.3"), none: await go("", {}, "10.0.0.4") }));`;
  const p = spawnSync(process.execPath, ["-e", src], { env: { ...process.env, JOIN_TOKEN: "up-door", BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }, encoding: "utf8" });
  let s: any = null; try { s = JSON.parse(p.stdout.trim().split("\n").at(-1) ?? ""); } catch { /* shown below */ }
  check("/upload on a JOIN_TOKEN server takes the door key as an Authorization Bearer header (and still by ?token=); a wrong or absent key is 401", s?.bearer === 415 && s.query === 415 && s.wrong === 401 && s.none === 401, s ? JSON.stringify(s) : `${p.status} ${p.stderr.slice(0, 300)}`); }
// ?token= is deprecated (Mica 11-03: Orrery moves to the header first): a query key is warned once per address, never logged
{ const { spawnSync } = await import("node:child_process");
  const src = `const { handleUpload } = await import(${JSON.stringify(new URL("../../server/upload.ts", import.meta.url).href)});
    const go = async (q, h, ip) => { const u = new URL("http://127.0.0.1/upload?as=script" + q); const r = await handleUpload(new Request(u, { method: "POST", body: "x", headers: h }), u, { requestIP: () => ({ address: ip }) }); return r.headers.get("deprecation"); };
    console.log(JSON.stringify({ q1: await go("&token=up-door", {}, "10.0.1.1"), q2: await go("&token=up-door", {}, "10.0.1.1"), bearer: await go("", { authorization: "Bearer up-door" }, "10.0.1.2") }));`;
  const p = spawnSync(process.execPath, ["-e", src], { env: { ...process.env, JOIN_TOKEN: "up-door", BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }, encoding: "utf8" });
  let s: any = null; try { s = JSON.parse(p.stdout.trim().split("\n").at(-1) ?? ""); } catch { /* shown below */ }
  const warns = p.stderr.split("\n").filter((l) => /\?token= is deprecated/.test(l));
  check("/upload by ?token= answers a Deprecation header and warns once per address without the key; Bearer gets neither", !!s?.q1 && !!s.q2 && s.bearer === null && warns.length === 1 && !/up-door/.test(p.stderr), `${JSON.stringify(s)} warns=${warns.length} ${p.stderr.slice(0, 300)}`); }
console.log(`${tally.passed} passed; ${tally.failed} failed`);
process.exit(tally.failed ? 1 : 0);
