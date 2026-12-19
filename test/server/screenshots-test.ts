// gate: runner=bun-test
// the broker speaks `capture` here, and an agent is a body with an agent's enrolment (tokenVerified), never a declaration
import { test, expect } from "bun:test";
import { fileURLToPath } from "node:url";
import { createScreenshotBroker, captureCapability, pngFromDataURL, imageFromDataURL, pixelAxisOutprivileges } from "../../server/screenshots.ts";
import { createInferenceBudget } from "../../server/inference-budget.ts";
import { resolveVisionConfig, clampVisionToBudget, estimateVisionTokens, formatDeliveredSize } from "../../shared/vision.js";
import type { World, Client } from "../../server/world.ts";
import { WAIT_SCALE, pause } from "../gate/wait.ts";   // a wall-clock bound stretches with PROTOCOL_TIMEOUT_SCALE (bot #333 187, 218)
import { withFakeClock } from "../harness/fake-clock.ts";
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWZkAAAAASUVORK5CYII=";
const cap = { version: 1, engine: "unreal", scene: "underwater-prototype" };
function setup(options = {}) {
  // these renderers have long been serving the world: no arrival window for having just joined (that rule's own tests
  // are below, "a roamer that arrived moments ago…")
  const broker = createScreenshotBroker({ cooldownMs: 0, timeoutMs: 100, arrivalTimeoutMs: 0, ...options });
  // a world has a folded state; an open one (no owner) lets every renderer in (server/access.ts)
  const world = { name: "test", clients: new Set<Client>(), state: { roles: {}, bans: {} } } as unknown as World;
  const make = (id: string, opts: Record<string, any> = {}) => {
    const messages: any[] = [];
    const trusted = opts.trustedRenderer !== undefined ? opts.trustedRenderer : Boolean(opts.renderer);
    const c = { id, world, spectator: false, gen: 1, surface: "world", trustedRenderer: trusted, ws: { readyState: 1, send: (s: string) => messages.push(JSON.parse(s)) }, ...opts } as Client;
    world.clients.add(c); return { c, messages };
  };
  const target = make("agent"), donor = make("player", { renderer: true, spectator: true, trustedRenderer: true });
  broker.configure(donor.c, cap);
  return { broker, world, make, target, donor };
}
test("strict capability normalization; uncredentialed configure is refused (#294)", () => {
  const { broker, make, donor } = setup(); expect(donor.c.capture).toEqual(cap);
  const untrusted = make("mallory", { trustedRenderer: false });
  broker.configure(untrusted.c, cap);
  expect(untrusted.c.capture).toBeUndefined();
  expect(captureCapability(cap)).toEqual(cap);
  for (const bad of [null, true, {}, { ...cap, version: 2 }, { ...cap, engine: "unknown" }, { ...cap, scene: "anything" }]) expect(captureCapability(bad)).toBeUndefined();
});
test("PNG container bounds, base64, signature, dimensions, truncation", () => {
  expect(pngFromDataURL(png)?.length).toBeGreaterThan(0);
  for (const bad of [null, "", "data:text/html;base64,abcd", png + "!", png.slice(0, -12), "data:image/png;base64," + "A".repeat(6_000_000)]) expect(pngFromDataURL(bad)).toBeNull();
  const bytes = Buffer.from(png.split(",")[1], "base64"); bytes.writeUInt32BE(100_000, 16);
  expect(pngFromDataURL("data:image/png;base64," + bytes.toString("base64"))).toBeNull();
});
test("auto selects Unreal; exact socket/session/world owns response; duplicate is inert", async () => {
  const { broker, world, make, donor } = setup();
  const thief = make("other", { renderer: true, spectator: true });
  const result = broker.request(world, "agent", "selfie");
  const request = donor.messages[0]; expect(request).toMatchObject({ type: "capture", follow: "agent", view: "selfie", width: 960, height: 540 });
  broker.receive(thief.c, { id: request.id, dataUrl: png }); expect(broker.pendingCount).toBe(1);
  donor.c.gen = 2; broker.receive(donor.c, { id: request.id, dataUrl: png }); expect(broker.pendingCount).toBe(1); donor.c.gen = 1;
  donor.c.world = null; broker.receive(donor.c, { id: request.id, dataUrl: png }); expect(broker.pendingCount).toBe(1); donor.c.world = world;
  broker.receive(donor.c, { id: request.id, dataUrl: png });
  expect(await result).toMatchObject({ ok: true, engine: "unreal", scene: "underwater-prototype" });
  broker.receive(donor.c, { id: request.id, dataUrl: png }); expect(broker.pendingCount).toBe(0);
});
test("legacy browser renderer and explicit selection remain compatible", async () => {
  const { broker, world, make, donor } = setup();
  const browser = make("legacy", { renderer: true, spectator: true });
  const result = broker.request(world, "agent", "bad-view", "browser");
  expect(donor.messages.length).toBe(0); expect(browser.messages[0].view).toBe("first");
  broker.receive(browser.c, { id: browser.messages[0].id, dataUrl: png });
  expect(await result).toMatchObject({ ok: true, engine: "browser", scene: "world-fold" });
});
test("no target, invalid selector, no donor, busy, invalid result, backpressure", async () => {
  const { broker, world, donor } = setup({ queueMs: 0 });   // busy answers at once when nothing may wait (queueing: below)
  expect(await broker.request(world, "missing")).toMatchObject({ status: 404 });
  expect(await broker.request(world, "agent", "first", "bad")).toMatchObject({ status: 400 });
  expect(await broker.request(world, "agent", "first", "browser")).toMatchObject({ status: 503, err: 'no browser renderer is currently serving world "test"' });
  const pending = broker.request(world, "agent");
  expect(await broker.request(world, "agent")).toMatchObject({ status: 429 });
  broker.receive(donor.c, { id: donor.messages[0].id, dataUrl: "invalid" }); expect(await pending).toMatchObject({ status: 502 });
  donor.c.ws.getBufferedAmount = () => 500_000; expect(await broker.request(world, "agent")).toMatchObject({ status: 429 });
});
test("bounded inflight work, cooldown, timeout cleanup", async () => {
  let time = 0;
  const { broker, world, donor } = setup({ cooldownMs: 2000, timeoutMs: 5, now: () => time, queueMs: 0 });
  expect(await broker.request(world, "agent")).toMatchObject({ status: 504 }); expect(broker.pendingCount).toBe(0);
  expect(await broker.request(world, "agent")).toMatchObject({ status: 429 }); time = 2000;
  const result = broker.request(world, "agent"); broker.retire(donor.c); expect(await result).toMatchObject({ status: 503 });
  const blocked = setup({ maxPending: 0, queueMs: 0 }); expect(await blocked.broker.request(blocked.world, "agent")).toMatchObject({ status: 429 });
});
test("the cooldown runs on a monotonic clock: a wall-clock step back doesn't turn a free renderer busy", async () => {
  await withFakeClock({ date: true }, async (clk) => {   // the system clock, as the broker would see it if it read it
    const { broker, world } = setup({ cooldownMs: 30, timeoutMs: 5, queueMs: 0 });   // the broker's own default clock
    expect(await broker.request(world, "agent")).toMatchObject({ status: 504 });
    await new Promise((r) => setTimeout(r, 60)); clk.advance(-3_600_000);   // NTP steps the clock back an hour
    expect(await broker.request(world, "agent")).toMatchObject({ status: 504 });   // asked again (and timed out), not 429
  });
});
test("opt-out, target disconnect, renderer retirement release pending work", async () => {
  for (const who of ["donor", "target", "opt-out"] as const) {
    const { broker, world, donor, target } = setup(); const result = broker.request(world, "agent");
    if (who === "opt-out") { donor.c.renderer = false; broker.configure(donor.c, null); } else broker.retire(who === "donor" ? donor.c : target.c);
    expect(await result).toMatchObject({ status: 503 }); expect(broker.pendingCount).toBe(0);
  }
});
test("transport send exception never escapes broker", async () => {
  const { broker, world, donor } = setup(); donor.c.ws.send = () => { throw Error("closed"); };
  expect(await broker.request(world, "agent")).toMatchObject({ status: 503 }); expect(broker.pendingCount).toBe(0);
});

// ---- roaming renderers ----
function roamSetup(opts = {}) {
  const all = new Set<Client>();
  const broker = createScreenshotBroker({ cooldownMs: 0, timeoutMs: 200, arrivalTimeoutMs: 400, travelMs: 400, pollMs: 10, allClients: () => all, ...opts });
  const worldOf = (name: string) => ({ name, clients: new Set<Client>(), state: { roles: {}, bans: {} } } as unknown as World);
  const join = (world: World, id: string, extra: Record<string, any> = {}) => {
    const messages: any[] = [];
    const trusted = extra.trustedRenderer !== undefined ? extra.trustedRenderer : Boolean(extra.renderer);
    const c = { id, world, spectator: false, gen: 1, surface: "world", trustedRenderer: trusted, ws: { readyState: 1, send: (s: string) => messages.push(JSON.parse(s)) }, ...extra } as Client;
    world.clients.add(c); all.add(c); return { c, messages };
  };
  const leave = (c: Client) => { c.world?.clients.delete(c); all.delete(c); c.world = null; };
  return { broker, worldOf, join, leave, all };
}
test("an agent alone in a world gets a roaming renderer sent there, and its screenshot", async () => {
  const { broker, worldOf, join, leave } = roamSetup();
  const lobby = worldOf("commons"), build = worldOf("my-build");
  const roamer = join(lobby, "renderer-mac-gpu-roam-commons", { renderer: true, roam: true, spectator: true });
  join(build, "agent");
  const result = broker.request(build, "agent", "third");
  await Bun.sleep(20);
  expect(roamer.messages.at(-1)).toEqual({ type: "renderer-travel", world: "my-build" });
  // the renderer re-joins: a NEW connection in the new world, still roaming
  leave(roamer.c); const arrived = join(build, "renderer-mac-gpu-roam-commons", { renderer: true, roam: true, spectator: true });
  await Bun.sleep(40);
  const shot = arrived.messages.find((m) => m.type === "capture"); expect(shot).toMatchObject({ follow: "agent", view: "third" });
  broker.receive(arrived.c, { id: shot.id, dataUrl: png });
  expect(await result).toMatchObject({ ok: true });
});
test("a world already served is never summoned to; a roamer busy elsewhere is not taken", async () => {
  const { broker, worldOf, join } = roamSetup();
  const a = worldOf("a"), b = worldOf("b");
  const roamer = join(a, "roam1", { renderer: true, roam: true, spectator: true });
  join(a, "agentA"); join(b, "agentB");
  const busy = broker.request(a, "agentA", "first");             // served in place: no travel
  expect(roamer.messages.some((m) => m.type === "renderer-travel")).toBe(false);
  const other = await broker.request(b, "agentB", "first");      // its only roamer is mid-shot in a
  expect(other).toMatchObject({ ok: false, status: 503 });
  // the cause, said once and true wherever the picture could come from (the door adds "try again in a while")
  expect(String((other as any).err)).toBe(`no renderer is currently serving world "${b.name}"`);
  broker.receive(roamer.c, { id: roamer.messages.find((m) => m.type === "capture").id, dataUrl: png }); await busy;
});
test("no roamer: an explicit 503; an Unreal-only request is never summoned", async () => {
  const { broker, worldOf, join } = roamSetup();
  const w = worldOf("alone"); join(w, "agent");
  expect(await broker.request(w, "agent")).toMatchObject({ ok: false, status: 503, err: `no renderer is currently serving world "alone"` });
  const lobby = worldOf("lobby"); const roamer = join(lobby, "roam", { renderer: true, roam: true, spectator: true });
  expect(await broker.request(w, "agent", "first", "unreal")).toMatchObject({ ok: false, status: 503 });
  expect(roamer.messages.length).toBe(0);
});
test("a renderer still loading says so: its words reach the asker as a retryable 503, never a partial image", async () => {
  const { broker, worldOf, join } = roamSetup();
  const w = worldOf("w"); const r = join(w, "renderer", { renderer: true, spectator: true }); join(w, "agent");
  const result = broker.request(w, "agent");
  const shot = r.messages.find((m) => m.type === "capture");
  broker.receive(r.c, { id: shot.id, error: "the renderer is still loading this world — 3 models still loading (12 in); try again in a few seconds" });
  expect(await result).toMatchObject({ ok: false, status: 503, err: expect.stringMatching(/still loading this world — 3 models/) });
});
test("prewarm: an agent arriving where no renderer serves sends one roamer, once", async () => {
  const { broker, worldOf, join } = roamSetup();
  const lobby = worldOf("lobby"), w = worldOf("fresh");
  const roamer = join(lobby, "roam", { renderer: true, roam: true, spectator: true });
  broker.prewarm(w); broker.prewarm(w);
  expect(roamer.messages.filter((m) => m.type === "renderer-travel")).toEqual([{ type: "renderer-travel", world: "fresh" }]);
  const served = worldOf("served"); join(served, "renderer", { renderer: true, spectator: true });
  broker.prewarm(served); expect(roamer.messages.length).toBe(1);
  await Bun.sleep(450);   // the unanswered summons expires
});
test("rotation: a parked roamer goes before one an agent is using; pre-warm never takes a world's roamer from it", async () => {
  const { broker, worldOf, join, leave } = roamSetup();
  const busyWorld = worldOf("busy"), parked = worldOf("parked"), fresh = worldOf("fresh"), fresh2 = worldOf("fresh2");
  // a roamer an agent is actively using (it asked a screenshot just now) — and one parked where nobody is
  const inUse = join(busyWorld, "roam-a", { renderer: true, roam: true, spectator: true });
  join(busyWorld, "agentBusy", { tokenVerified: true });
  const shot = broker.request(busyWorld, "agentBusy");
  broker.receive(inUse.c, { id: inUse.messages.find((m) => m.type === "capture").id, dataUrl: png }); await shot;
  const free = join(parked, "roam-b", { renderer: true, roam: true, spectator: true });
  // a new agent elsewhere: the PARKED roamer is sent, not the one in use
  join(fresh, "agentFresh", { tokenVerified: true }); broker.prewarm(fresh);
  expect(free.messages.at(-1)).toEqual({ type: "renderer-travel", world: "fresh" });
  expect(inUse.messages.some((m) => m.type === "renderer-travel")).toBe(false);
  // with only the in-use roamer left: a pre-warm does NOT take it…
  leave(free.c); join(fresh2, "agentFresh2", { tokenVerified: true }); broker.prewarm(fresh2);
  expect(inUse.messages.some((m) => m.type === "renderer-travel")).toBe(false);
  // …but a screenshot actually asked does (never refused while a roamer the destination admits is in a world and not
  // mid-shot)
  await Bun.sleep(450);   // the unanswered pre-warm summons for fresh expires
  void broker.request(fresh2, "agentFresh2"); await Bun.sleep(30);
  expect(inUse.messages.at(-1)).toEqual({ type: "renderer-travel", world: "fresh2" });
  await Bun.sleep(450);
});
test("maxWaitMs: a roamer's journey, then the larger of its arrival window and the frame window", () => {
  const { broker } = roamSetup();   // travelMs 400, arrivalTimeoutMs 400, timeoutMs 200
  expect(broker.maxWaitMs).toBe(400 + 400);
  broker.setFrameTimeout(900);      // a frame window past the arrival window
  expect(broker.maxWaitMs).toBe(400 + 900);
});
test("at SCREENSHOT_TIMEOUT_SEC's cap, GET /screenshot's per-request timeout still covers the broker's longest wait", () => {
  const broker = createScreenshotBroker();   // the server's defaults: a 25 s journey, a 40 s arrival window
  broker.setFrameTimeout(225_000);         // config.ts's largest accepted window
  // routes.ts sets min(255, ceil(maxWaitMs / 1000) + 5) seconds: at the cap, the 255 must not bind
  expect(Math.ceil(broker.maxWaitMs / 1000) + 5).toBeLessThanOrEqual(255);
});
/** Resolve once `pred` holds, polling, or fail naming `what` after `ms`. */
async function until(pred: () => boolean, what: string, ms = 5000) {
  const end = Date.now() + ms;
  while (!pred()) { if (Date.now() > end) throw new Error(`${what}: not within ${ms} ms`); await Bun.sleep(5); }
}
test("a summoned roamer gets the frame window when it is longer than the arrival window", async () => {
  // a journey long enough for the test's own steps; the arrival window stays 400 ms
  const { broker, worldOf, join, leave } = roamSetup({ travelMs: 10_000 });
  broker.setFrameTimeout(3000);
  const lobby = worldOf("commons"), build = worldOf("my-build");
  const roamer = join(lobby, "roam", { renderer: true, roam: true, spectator: true });
  join(build, "agent");
  const result = broker.request(build, "agent", "third");
  await until(() => roamer.messages.some((m) => m.type === "renderer-travel"), "the summons");
  expect(roamer.messages.at(-1)).toEqual({ type: "renderer-travel", world: "my-build" });
  leave(roamer.c); const arrived = join(build, "roam", { renderer: true, roam: true, spectator: true });
  await until(() => arrived.messages.some((m) => m.type === "capture"), "the capture's dispatch");
  const shot = arrived.messages.find((m) => m.type === "capture");
  await Bun.sleep(1000);             // past the 400 ms arrival window, well inside the 3 s frame window
  broker.receive(arrived.c, { id: shot.id, dataUrl: png });
  expect(await result).toMatchObject({ ok: true });
});
test("a connection's dropped replies log one line per dropLogMs (10 s by default), the rest counted into its next line", () => {
  let time = 0; const lines: string[] = [];
  const { broker, worldOf, join } = roamSetup({ now: () => time, log: (l: string) => lines.push(l) });
  const w = worldOf("w");
  const claimant = join(w, "claimant", { renderer: true, spectator: true });   // the renderer flag, claimed with no credential
  const other = join(w, "other", { spectator: true });                         // no renderer flag at all
  for (let i = 0; i < 5; i++) broker.receive(claimant.c, { id: `x${i}`, dataUrl: png });
  expect(lines).toHaveLength(1); expect(lines[0]).toContain('"x0"');
  broker.receive(other.c, { id: "y0", dataUrl: png });   // each connection is bounded on its own
  expect(lines).toHaveLength(2); expect(lines[1]).toContain("not a renderer");
  time = 9_999; broker.receive(claimant.c, { id: "x5", dataUrl: png });
  expect(lines).toHaveLength(2);
  time = 10_000; broker.receive(claimant.c, { id: "x6", dataUrl: png });
  expect(lines).toHaveLength(3); expect(lines[2]).toContain('"x6"'); expect(lines[2]).toContain("and 5 more");
  // the window starts again at the line just written, and so does the count
  time = 10_001; broker.receive(claimant.c, { id: "x7", dataUrl: png });
  expect(lines).toHaveLength(3);
  time = 20_000; broker.receive(claimant.c, { id: "x8", dataUrl: png });
  expect(lines).toHaveLength(4); expect(lines[3]).toContain('"x8"'); expect(lines[3]).toContain("and 1 more");
});
test("a reply for a screenshot dispatched to another renderer is a drop like any other, bounded per connection", async () => {
  const lines: string[] = [];
  const { broker, world, make, donor } = setup({ log: (l: string) => lines.push(l) });
  const other = make("other", { renderer: true, spectator: true });
  const result = broker.request(world, "agent");
  const request = donor.messages[0];
  for (let i = 0; i < 5; i++) broker.receive(other.c, { id: request.id, dataUrl: png });
  const fromOther = lines.filter((l) => l.includes('from "other"'));
  expect(fromOther).toHaveLength(1); expect(fromOther[0]).toContain('it was sent to "player"');
  expect(broker.pendingCount).toBe(1);
  broker.receive(donor.c, { id: request.id, dataUrl: png });
  expect(await result).toMatchObject({ ok: true });
});

// ---- a first screenshot comes back with a picture ----
test("a busy renderer is waited for: two asks at once both come back with a picture", async () => {
  const { broker, world, donor } = setup({ pollMs: 5, queueMs: 2000, timeoutMs: 1000 });
  const first = broker.request(world, "agent"), second = broker.request(world, "agent");
  await Bun.sleep(20);
  expect(donor.messages.filter((m) => m.type === "capture").length).toBe(1);   // one at a time per renderer
  broker.receive(donor.c, { id: donor.messages[0].id, dataUrl: png });
  expect(await first).toMatchObject({ ok: true });
  await Bun.sleep(30);
  const next = donor.messages.filter((m) => m.type === "capture");
  expect(next.length).toBe(2);
  broker.receive(donor.c, { id: next[1].id, dataUrl: png });
  expect(await second).toMatchObject({ ok: true });
});
test("…waiting is bounded: a renderer busy past queueMs is still 'busy', and a body that leaves is 404", async () => {
  const { broker, world, donor, target } = setup({ pollMs: 5, queueMs: 60, timeoutMs: 1000 });
  void broker.request(world, "agent");
  const t0 = Date.now(); const late = await broker.request(world, "agent");
  expect(late).toMatchObject({ ok: false, status: 429 }); expect(Date.now() - t0).toBeGreaterThanOrEqual(50);
  const queued = broker.request(world, "agent");
  world.clients.delete(target.c);
  expect(await queued).toMatchObject({ ok: false, status: 404 });
  broker.retire(donor.c);
});
test("the renderer is told how long it may load the world: its frame window less the margin", async () => {
  const { broker, world, donor } = setup({ timeoutMs: 12_000, settleMarginMs: 2_000 });
  const r = broker.request(world, "agent");
  expect(donor.messages[0]).toMatchObject({ type: "capture", wait: 10_000 });
  broker.receive(donor.c, { id: donor.messages[0].id, dataUrl: png }); await r;
});
test("a summoned roamer gets the arrival window to load the world, cut to the request's deadline", async () => {
  const { broker, worldOf, join, leave } = roamSetup({ travelMs: 10_000, arrivalTimeoutMs: 40_000, timeoutMs: 12_000, budgetMs: 55_000, settleMarginMs: 2_000 });
  const lobby = worldOf("lobby"), w = worldOf("w");
  const roamer = join(lobby, "roam", { renderer: true, roam: true, spectator: true }); join(w, "agent");
  const result = broker.request(w, "agent");
  await Bun.sleep(20); leave(roamer.c);
  const there = join(w, "roam", { renderer: true, roam: true, spectator: true });
  await Bun.sleep(40);
  const shot = there.messages.find((m) => m.type === "capture");
  // the full arrival window (40 s) fits inside the 55 s deadline after a quick journey: 40 s less the 2 s margin
  expect(shot.wait).toBe(38_000);
  broker.receive(there.c, { id: shot.id, dataUrl: png }); expect(await result).toMatchObject({ ok: true });
  // a deadline shorter than the arrival window cuts the renderer's wait to fit it
  const tight = roamSetup({ travelMs: 10_000, arrivalTimeoutMs: 40_000, timeoutMs: 1_000, budgetMs: 5_000, settleMarginMs: 1_000 });
  const l2 = tight.worldOf("lobby"), w2 = tight.worldOf("w2");
  const r2 = tight.join(l2, "roam", { renderer: true, roam: true, spectator: true }); tight.join(w2, "agent");
  const res2 = tight.broker.request(w2, "agent"); await Bun.sleep(20); tight.leave(r2.c);
  const t2 = tight.join(w2, "roam", { renderer: true, roam: true, spectator: true }); await Bun.sleep(40);
  const s2 = t2.messages.find((m) => m.type === "capture");
  expect(s2.wait).toBeLessThanOrEqual(4_000); expect(s2.wait).toBeGreaterThan(3_000);
  tight.broker.receive(t2.c, { id: s2.id, dataUrl: png }); await res2;
});
test("sweep: an agent's world with no renderer gets a PARKED roamer; a served world and a roamer in use are left alone", async () => {
  const { broker, worldOf, join } = roamSetup({ sweepAfterMs: 0 });
  const lobby = worldOf("lobby"), a = worldOf("a"), b = worldOf("b"), served = worldOf("served"), used = worldOf("used");
  const parked = join(lobby, "roam-parked", { renderer: true, roam: true, spectator: true });
  const inUse = join(used, "roam-used", { renderer: true, roam: true, spectator: true });
  join(used, "agentUsed", { tokenVerified: true });
  join(served, "renderer", { renderer: true, spectator: true }); join(served, "agentServed", { tokenVerified: true });
  join(a, "agentA", { tokenVerified: true }); join(b, "agentB", { tokenVerified: true });
  broker.sweep();
  const sentTo = parked.messages.filter((m) => m.type === "renderer-travel").map((m) => m.world);
  expect(sentTo.length).toBe(1);                                   // one parked roamer goes to ONE world, not two
  expect(["a", "b"]).toContain(sentTo[0]);
  expect(inUse.messages.some((m) => m.type === "renderer-travel")).toBe(false);   // never taken from an agent's world
  broker.sweep();                                                  // a second sweep while it travels sends nothing new
  expect(parked.messages.filter((m) => m.type === "renderer-travel").length).toBe(1);
  await Bun.sleep(450);
});
test("sweep: a world with no agent in it is not served, and a roamer restarted into its lobby goes back", async () => {
  const { broker, worldOf, join, leave } = roamSetup({ sweepAfterMs: 0 });
  const lobby = worldOf("lobby"), empty = worldOf("empty"), w = worldOf("w");
  join(empty, "a-person");                                         // people alone don't need a renderer
  const roamer = join(lobby, "roam", { renderer: true, roam: true, spectator: true });
  broker.sweep(); expect(roamer.messages.length).toBe(0);
  join(w, "agent", { tokenVerified: true });
  // the roamer served w, then its watchdog restarted it into its lobby: a new connection there
  leave(roamer.c); const back = join(lobby, "roam", { renderer: true, roam: true, spectator: true });
  broker.sweep();
  expect(back.messages.filter((m) => m.type === "renderer-travel")).toEqual([{ type: "renderer-travel", world: "w" }]);
  await Bun.sleep(450);
});
test("sweep waits out a start (renderers reconnecting), then serves", async () => {
  let time = 0;
  const { broker, worldOf, join } = roamSetup({ now: () => time, sweepAfterMs: 30_000 });
  const lobby = worldOf("lobby"), w = worldOf("w");
  const roamer = join(lobby, "roam", { renderer: true, roam: true, spectator: true }); join(w, "agent", { tokenVerified: true });
  time = 29_000; broker.sweep(); expect(roamer.messages.length).toBe(0);
  time = 30_000; broker.sweep(); expect(roamer.messages).toEqual([{ type: "renderer-travel", world: "w" }]);
});
test("sweep leaves a world whose own renderer is restarting; a roamer that came while it was gone is free again", async () => {
  let time = 0;
  const { broker, worldOf, join, leave } = roamSetup({ now: () => time, sweepAfterMs: 0, pinnedGraceMs: 120_000, travelMs: 400 });
  const lobby = worldOf("lobby"), commons = worldOf("commons"), other = worldOf("other");
  const pinned = join(commons, "renderer-mac-gpu-commons", { renderer: true, spectator: true, trustedRenderer: true });
  join(commons, "agentC", { tokenVerified: true });
  const roamer = join(lobby, "roam", { renderer: true, roam: true, spectator: true });
  broker.sweep();                                       // commons is served: nothing to do, and its renderer is noted
  leave(pinned.c);                                      // the commons renderer restarts…
  time = 60_000; broker.sweep();
  expect(roamer.messages.length).toBe(0);               // …a minute in, no roamer is sent to load the commons for nothing
  time = 125_000; broker.sweep();                       // past the grace it really is unserved: a roamer goes
  expect(roamer.messages.at(-1)).toEqual({ type: "renderer-travel", world: "commons" });
  // the roamer arrives; then the commons renderer is back: the roamer is not needed there, so it counts as parked
  leave(roamer.c); const inCommons = join(commons, "roam", { renderer: true, roam: true, spectator: true });
  join(commons, "renderer-mac-gpu-commons", { renderer: true, spectator: true, trustedRenderer: true });
  join(other, "agentO", { tokenVerified: true });
  await Bun.sleep(30);                                  // the summons to commons sees its roamer arrive
  time = 200_000; broker.sweep();
  expect(inCommons.messages.at(-1)).toEqual({ type: "renderer-travel", world: "other" });
});
// ---- review of #279: a fair, bounded queue; retryable only when it is; the caller's budget; sweep back-off ----
/** A hand-driven poll for queue tests: each waiter's next look at its renderers waits here until the test lets
 *  it go, in the order the test chooses, so who looks first is decided, not left to timers. */
function manualPolls() {
  const looks: (() => void)[] = [];
  const settle = async () => { for (let i = 0; i < 5; i++) await Bun.sleep(0); };
  return {
    pollSleep: () => new Promise<void>((res) => { looks.push(res); }),
    waiting: () => looks.length,
    /** let the i-th waiting look happen (0 = the one that started waiting earliest) */
    async look(i: number) { const [go] = looks.splice(i, 1); go(); await settle(); },
    settle,
  };
}
test("the queue is first come, first served: an older ask is never passed by a newer one", async () => {
  const polls = manualPolls();
  const { broker, world, donor } = setup({ queueMs: 5000, timeoutMs: 3000, pollSleep: polls.pollSleep });
  const shots = () => donor.messages.filter((m) => m.type === "capture");
  const holding = broker.request(world, "agent");                    // the renderer is busy
  const order: string[] = [];
  const older = broker.request(world, "agent").then((r) => { order.push("older"); return r; });
  await polls.settle();
  const newer = broker.request(world, "agent").then((r) => { order.push("newer"); return r; });
  await polls.settle();
  expect(polls.waiting()).toBe(2);                                    // [older's look, newer's look]
  broker.receive(donor.c, { id: shots()[0].id, dataUrl: png }); await holding;   // the renderer is free
  await polls.look(1);                                                // the NEWER looks first…
  expect(shots().length).toBe(1);                                     // …and leaves the renderer to the older
  await polls.look(0);                                                // the older looks: it takes it
  expect(shots().length).toBe(2);
  broker.receive(donor.c, { id: shots()[1].id, dataUrl: png });
  expect((await older).ok).toBe(true); expect(order).toEqual(["older"]);
  await polls.look(0);                                                // now the newer's turn
  broker.receive(donor.c, { id: shots()[2].id, dataUrl: png });
  expect((await newer).ok).toBe(true); expect(order).toEqual(["older", "newer"]);
});
test("…and a new ask arriving as the renderer comes free does not jump ahead of one already waiting", async () => {
  const { broker, world, donor } = setup({ pollMs: 50, queueMs: 5000, timeoutMs: 2000 });
  const first = broker.request(world, "agent");
  await Bun.sleep(5);
  let waitedServed = false;
  const waited = broker.request(world, "agent").then((r) => { waitedServed = true; return r; });
  await Bun.sleep(5);
  broker.receive(donor.c, { id: donor.messages[0].id, dataUrl: png }); await first;   // the renderer is free…
  let lateServed = false;
  const late = broker.request(world, "agent").then((r) => { lateServed = true; return r; });   // …and a new ask arrives at once
  await Bun.sleep(80);
  const shots = donor.messages.filter((m) => m.type === "capture");
  expect(shots.length).toBe(2);                     // the second dispatch went to the ask that was waiting
  broker.receive(donor.c, { id: shots[1].id, dataUrl: png });
  expect(await waited).toMatchObject({ ok: true }); expect(lateServed).toBe(false);
  await Bun.sleep(80);
  broker.receive(donor.c, { id: donor.messages.filter((m) => m.type === "capture")[2].id, dataUrl: png });
  expect(await late).toMatchObject({ ok: true }); expect(waitedServed).toBe(true);
});
test("at most maxQueued asks wait; past that, busy at once (marked retryable)", async () => {
  const { broker, world, donor } = setup({ pollMs: 5, queueMs: 5000, timeoutMs: 2000, maxQueued: 1 });
  void broker.request(world, "agent"); await Bun.sleep(5);
  void broker.request(world, "agent"); await Bun.sleep(5);   // the one allowed to wait
  const t0 = Date.now(); const third = await broker.request(world, "agent");
  expect(third).toMatchObject({ ok: false, status: 429, retryAfter: 2 }); expect(Date.now() - t0).toBeLessThan(50 * WAIT_SCALE);
  broker.retire(donor.c);
});
test("retryAfter marks only what asking again soon can fix", async () => {
  // the renderer's own "still loading" refusal, a timeout, a renderer gone mid-shot: retryable
  const { broker, worldOf, join } = roamSetup({ timeoutMs: 30 });
  const w = worldOf("w"); const r = join(w, "renderer", { renderer: true, spectator: true }); join(w, "agent");
  const refused = broker.request(w, "agent");
  broker.receive(r.c, { id: r.messages.find((m) => m.type === "capture").id, error: "the renderer is still loading this world — 1 model still loading (0 in); try again in a few seconds" });
  expect(await refused).toMatchObject({ status: 503, retryAfter: 2 });
  const notInScene = broker.request(w, "agent");
  broker.receive(r.c, { id: r.messages.filter((m) => m.type === "capture")[1].id, error: "agent not in local scene (still loading?)" });
  expect(await notInScene).toMatchObject({ status: 503, retryAfter: 2 });
  // a refusal that would fail the same way again (a capture that throws) is answered without Retry-After
  const broken = broker.request(w, "agent");
  broker.receive(r.c, { id: r.messages.filter((m) => m.type === "capture")[2].id, error: "TypeError: cannot read the canvas" });
  const brokenR = await broken; expect(brokenR).toMatchObject({ status: 503 }); expect((brokenR as any).retryAfter).toBeUndefined();
  expect(await broker.request(w, "agent")).toMatchObject({ status: 504, retryAfter: 2 });
  const gone = broker.request(w, "agent"); broker.retire(r.c);
  expect(await gone).toMatchObject({ status: 503, retryAfter: 2 });
  // no renderer and no roamer to send, invite-only, an Unreal-only ask with none: not retryable
  const alone = worldOf("alone"); join(alone, "agent");
  const none = await broker.request(alone, "agent"); expect(none.ok).toBe(false); expect((none as any).retryAfter).toBeUndefined();
  const unreal = await broker.request(alone, "agent", "first", "unreal"); expect((unreal as any).retryAfter).toBeUndefined();
});
test("a caller's budget bounds the request: the renderer's wait is cut to it", async () => {
  const { broker, world, donor } = setup({ timeoutMs: 12_000, settleMarginMs: 2_000 });
  const r = broker.request(world, "agent", "first", "auto", {}, undefined, 6_000);
  // the budget less 0.5 s (answered inside it) less the 2 s margin for the capture and the send
  expect(donor.messages[0].wait).toBeLessThanOrEqual(3_500); expect(donor.messages[0].wait).toBeGreaterThan(3_000);
  broker.receive(donor.c, { id: donor.messages[0].id, dataUrl: png }); await r;
});
test("a roamer that never arrives is backed off itself, so the next sweep sends a healthy one", async () => {
  let time = 0; const lines: string[] = [];
  const { broker, worldOf, join, leave } = roamSetup({ now: () => time, sweepAfterMs: 0, travelMs: 400, pollMs: 10,
    sweepBackoffMs: 15_000, log: (l: string) => lines.push(l) });
  const lobby = worldOf("lobby"), lobby2 = worldOf("lobby2"), w = worldOf("w");
  const broken = join(lobby, "roam-broken", { renderer: true, roam: true, spectator: true });   // ranks first, never travels
  join(w, "agent", { tokenVerified: true });
  broker.sweep(); expect(broken.messages.length).toBe(1);
  time = 500; await Bun.sleep(40);                                  // its journey expires
  expect(lines.some((l) => /roamer "roam-broken" did not arrive in "w" within 0.4s — it is sent nowhere for 15s/.test(l))).toBe(true);
  const healthy = join(lobby2, "roam-healthy", { renderer: true, roam: true, spectator: true });
  time = 1_000; broker.sweep();
  expect(broken.messages.length).toBe(1);                           // the broken roamer is not sent again…
  expect(healthy.messages.at(-1)).toEqual({ type: "renderer-travel", world: "w" });   // …a healthy one goes instead
  // the healthy one arrives; later the world needs a roamer again and only the broken one is free, still backed off
  leave(healthy.c); const there = join(w, "roam-healthy", { renderer: true, roam: true, spectator: true });
  await Bun.sleep(30); leave(there.c);
  time = 10_000; broker.sweep(); expect(broken.messages.length).toBe(1);
  time = 16_000; broker.sweep(); expect(broken.messages.length).toBe(2);   // after its back-off, it may try again
  time = 16_500; await Bun.sleep(40);
  expect(lines.some((l) => /roam-broken.*sent nowhere for 30s/.test(l))).toBe(true);   // and failing again doubles it
});
test("…an asked screenshot still takes a backed-off roamer when it is the only one, and arriving clears its back-off", async () => {
  let time = 0;
  const { broker, worldOf, join } = roamSetup({ now: () => time, sweepAfterMs: 0, travelMs: 400, pollMs: 10, timeoutMs: 200 });
  const lobby = worldOf("lobby"), w = worldOf("w"), v = worldOf("v");
  const roamer = join(lobby, "roam", { renderer: true, roam: true, spectator: true }); join(w, "agent", { tokenVerified: true });
  // a roamer travels by rejoining on a new connection (client/lib/net.js rejoin); here one Client is moved between worlds instead
  const travel = (to: World) => { roamer.c.world?.clients.delete(roamer.c); roamer.c.world = to; to.clients.add(roamer.c); };
  broker.sweep(); time = 500; await Bun.sleep(40);                  // a failed journey to w: backed off
  join(v, "agentV", { tokenVerified: true });
  broker.prewarm(v); expect(roamer.messages.length).toBe(1);        // pre-warm skips it
  const asked = broker.request(v, "agentV"); await Bun.sleep(20);   // an asked screenshot takes it: no other roamer can go
  expect(roamer.messages.at(-1)).toEqual({ type: "renderer-travel", world: "v" });
  travel(v); await Bun.sleep(40);                                    // it arrives (in v, which it was sent to)
  const shot = roamer.messages.find((m) => m.type === "capture"); broker.receive(roamer.c, { id: shot.id, dataUrl: png });
  expect(await asked).toMatchObject({ ok: true });
  // arriving cleared its back-off: back in its lobby, the next sweep sends it to w (still unserved) at once
  travel(lobby);
  time = 1_000; broker.sweep();                                      // past its last journey's window, well inside a 15 s back-off
  expect(roamer.messages.at(-1)).toEqual({ type: "renderer-travel", world: "w" });
  await Bun.sleep(450);
});
test("a renderer that goes while a request waits for it: 503 with Retry-After, not the permanent 'no roamer' answer", async () => {
  const { broker, world, donor } = setup({ pollMs: 5, queueMs: 3_000, timeoutMs: 3_000 });
  void broker.request(world, "agent"); await Bun.sleep(5);           // the renderer is busy
  const waiting = broker.request(world, "agent"); await Bun.sleep(10);
  world.clients.delete(donor.c); broker.retire(donor.c);            // and then gone
  expect(await waiting).toMatchObject({ ok: false, status: 503, retryAfter: 2 });
});
test("a pinned renderer leaving starts its grace at once, before any sweep has seen it", async () => {
  let time = 0;
  const { broker, worldOf, join, leave } = roamSetup({ now: () => time, sweepAfterMs: 0, pinnedGraceMs: 120_000 });
  const lobby = worldOf("lobby"), commons = worldOf("commons");
  const roamer = join(lobby, "roam", { renderer: true, roam: true, spectator: true });
  const pinned = join(commons, "renderer-mac-gpu-commons", { renderer: true, spectator: true, trustedRenderer: true }); join(commons, "agentC", { tokenVerified: true });
  time = 1_000; broker.retire(pinned.c); leave(pinned.c);   // it restarts; no sweep ran while it was there
  time = 20_000; broker.sweep();
  expect(roamer.messages.length).toBe(0);
});
// ---- second review of #279 ----
test("a journey longer than the caller's budget: answered early, retryable, and no screenshot is sent to the arriving roamer", async () => {
  const { broker, worldOf, join, leave } = roamSetup({ travelMs: 10_000, timeoutMs: 200, pollMs: 10 });
  const lobby = worldOf("lobby"), w = worldOf("far");
  const roamer = join(lobby, "roam", { renderer: true, roam: true, spectator: true }); join(w, "agent");
  const t0 = Date.now(); const r = await broker.request(w, "agent", "first", "auto", {}, undefined, 1_000);
  expect(r).toMatchObject({ ok: false, status: 503, retryAfter: 2, err: expect.stringMatching(/a roaming renderer is on its way/) });
  expect(Date.now() - t0).toBeLessThan(1_200 * WAIT_SCALE);                       // the 1 s budget, less a frame's minimum
  expect(roamer.messages.filter((m) => m.type === "renderer-travel")).toEqual([{ type: "renderer-travel", world: "far" }]);   // it keeps coming
  // it arrives (a new connection in far): the answered request sends it no screenshot
  leave(roamer.c); const arrived = join(w, "roam", { renderer: true, roam: true, spectator: true });
  await pause("the broker polls every 10 ms: a screenshot for the arrived roamer would be sent well inside 200 ms", 200);
  expect(roamer.messages.some((m) => m.type === "capture") || arrived.messages.some((m) => m.type === "capture")).toBe(false);
});
test("a capture-donating player leaving is not a pinned renderer restarting, and a roamer beside one is still needed", async () => {
  let time = 0;
  const { broker, worldOf, join, leave } = roamSetup({ now: () => time, sweepAfterMs: 0 });
  const lobby = worldOf("lobby"), w = worldOf("w"), other = worldOf("other");
  const parked = join(lobby, "roam", { renderer: true, roam: true, spectator: true });
  const donor = join(w, "player", { capture: { version: 1, engine: "unreal", scene: "world-projection" } });
  join(w, "agentW", { tokenVerified: true });
  time = 1_000; broker.retire(donor.c); leave(donor.c);               // the donating player leaves
  broker.sweep();
  expect(parked.messages.at(-1)).toEqual({ type: "renderer-travel", world: "w" });   // served at once: no grace
  // a roamer beside a capture donor (not a pinned renderer) is not parked: another world's sweep leaves it alone
  const w2 = worldOf("w2"), beside = join(w2, "roam2", { renderer: true, roam: true, spectator: true });
  join(w2, "player2", { capture: { version: 1, engine: "unreal", scene: "world-projection" } }); join(w2, "agentW2", { tokenVerified: true });
  join(other, "agentO", { tokenVerified: true });
  time = 2_000; broker.sweep();
  expect(beside.messages.some((m) => m.type === "renderer-travel")).toBe(false);
  await Bun.sleep(450);
});
test("first come, first served holds across 'auto' and 'browser' asks for one browser renderer", async () => {
  // only a browser renderer here, so both kinds of ask compete for it; the newer ('auto') ask looks first once it is free
  const polls = manualPolls();
  const { broker, worldOf, join } = roamSetup({ queueMs: 5000, timeoutMs: 3000, travelMs: 10_000, pollSleep: polls.pollSleep });
  const w = worldOf("w"); const legacy = join(w, "legacy", { renderer: true, spectator: true }); join(w, "agent");
  const shots = () => legacy.messages.filter((m) => m.type === "capture");
  const holding = broker.request(w, "agent", "first", "browser");
  const order: string[] = [];
  const older = broker.request(w, "agent", "first", "browser").then((r) => { order.push("browser"); return r; });
  await polls.settle();
  const newer = broker.request(w, "agent", "first", "auto").then((r) => { order.push("auto"); return r; });
  await polls.settle();
  expect(polls.waiting()).toBe(2);
  broker.receive(legacy.c, { id: shots()[0].id, dataUrl: png }); await holding;
  await polls.look(1);                                                // the 'auto' ask looks first…
  expect(shots().length).toBe(1);                                     // …and leaves it to the older 'browser' ask
  await polls.look(0);
  expect(shots().length).toBe(2);
  broker.receive(legacy.c, { id: shots()[1].id, dataUrl: png });
  expect((await older).ok).toBe(true); expect(order).toEqual(["browser"]);
  await polls.look(0);
  broker.receive(legacy.c, { id: shots()[2].id, dataUrl: png });
  expect((await newer).ok).toBe(true); expect(order).toEqual(["browser", "auto"]);
});
test("an Unreal-only waiter does not hold back a browser ask for a renderer it could not use", async () => {
  const { broker, world, donor, make } = setup({ pollMs: 5, queueMs: 3000, timeoutMs: 3000 });
  const legacy = make("legacy", { renderer: true, spectator: true });
  void broker.request(world, "agent", "first", "unreal"); await Bun.sleep(5);   // the donor is now busy
  const unrealWaiter = broker.request(world, "agent", "first", "unreal"); await Bun.sleep(5);   // waits for the donor
  const browser = broker.request(world, "agent", "first", "browser");
  await Bun.sleep(30);
  const shot = legacy.messages.find((m) => m.type === "capture"); expect(shot).toBeDefined();   // served by the free browser renderer
  broker.receive(legacy.c, { id: shot.id, dataUrl: png });
  expect(await browser).toMatchObject({ ok: true });
  broker.retire(donor.c); await unrealWaiter;
});
// ---- third review of #279 ----
test("a roamer that arrived moments ago (swept, pre-warmed) gets the arrival window to load the world; a pinned renderer does not", async () => {
  let time = 100_000;
  const { broker, worldOf, join } = roamSetup({ now: () => time, timeoutMs: 12_000, arrivalTimeoutMs: 40_000, travelMs: 25_000, settleMarginMs: 2_000 });
  const w = worldOf("w"); join(w, "agent");
  const swept = join(w, "roam", { renderer: true, roam: true, spectator: true });
  broker.noteJoin(swept.c);                                 // the server notes every join
  time += 3_000;                                            // the agent asks 3 s after the sweep's roamer arrived
  const r = broker.request(w, "agent");
  expect(swept.messages.find((m) => m.type === "capture").wait).toBe(38_000);   // the arrival window, not the 12 s frame window
  broker.receive(swept.c, { id: swept.messages.find((m) => m.type === "capture").id, dataUrl: png }); await r;
  time += 60_000;                                           // long settled: the frame window again
  const r2 = broker.request(w, "agent");
  expect(swept.messages.filter((m) => m.type === "capture")[1].wait).toBe(10_000);
  broker.receive(swept.c, { id: swept.messages.filter((m) => m.type === "capture")[1].id, dataUrl: png }); await r2;
  // a PINNED renderer that just joined keeps the operator's frame window (SCREENSHOT_TIMEOUT_SEC governs it)
  const p = worldOf("p"); join(p, "agentP");
  const pinned = join(p, "renderer-mac-gpu-p", { renderer: true, spectator: true }); broker.noteJoin(pinned.c);
  time += 1_000;
  const r3 = broker.request(p, "agentP");
  expect(pinned.messages.find((m) => m.type === "capture").wait).toBe(10_000);
  broker.receive(pinned.c, { id: pinned.messages.find((m) => m.type === "capture").id, dataUrl: png }); await r3;
});
test("the queue cap is per world: waiters in one world do not turn another world's ask into 'busy'", async () => {
  const { broker, worldOf, join } = roamSetup({ pollMs: 5, queueMs: 3_000, timeoutMs: 3_000, travelMs: 10_000, maxQueued: 1, maxQueuedTotal: 64 });
  const a = worldOf("a"), b = worldOf("b");
  const ra = join(a, "ra", { renderer: true, spectator: true }), rb = join(b, "rb", { renderer: true, spectator: true });
  join(a, "agentA"); join(b, "agentB");
  void broker.request(a, "agentA"); await Bun.sleep(5);                  // a's renderer busy
  void broker.request(a, "agentA"); await Bun.sleep(5);                  // a's one allowed waiter
  const t0 = Date.now(); expect(await broker.request(a, "agentA")).toMatchObject({ status: 429 }); expect(Date.now() - t0).toBeLessThan(50 * WAIT_SCALE);
  void broker.request(b, "agentB"); await Bun.sleep(5);                  // b's renderer busy
  const waitsInB = broker.request(b, "agentB"); await Bun.sleep(30);     // b still has room to wait
  let settled = false; void waitsInB.then(() => { settled = true; });
  await Bun.sleep(20); expect(settled).toBe(false);
  broker.retire(ra.c); broker.retire(rb.c);
});
test("…and a global ceiling still bounds all waiters", async () => {
  const { broker, worldOf, join } = roamSetup({ pollMs: 5, queueMs: 3_000, timeoutMs: 3_000, travelMs: 10_000, maxQueued: 16, maxQueuedTotal: 1 });
  const a = worldOf("a"), b = worldOf("b");
  const ra = join(a, "ra", { renderer: true, spectator: true }), rb = join(b, "rb", { renderer: true, spectator: true });
  join(a, "agentA"); join(b, "agentB");
  void broker.request(a, "agentA"); void broker.request(b, "agentB"); await Bun.sleep(5);   // both renderers busy
  void broker.request(a, "agentA"); await Bun.sleep(5);                                    // the one waiter allowed in all
  expect(await broker.request(b, "agentB")).toMatchObject({ status: 429 });
  broker.retire(ra.c); broker.retire(rb.c);
});
// ---- fifth review of #279 ----
test("an asker that went away leaves the queue: it is never dispatched, and does not hold back the next ask", async () => {
  const polls = manualPolls();
  const { broker, world, donor } = setup({ queueMs: 5000, timeoutMs: 3000, pollSleep: polls.pollSleep });
  const shots = () => donor.messages.filter((m) => m.type === "capture");
  const holding = broker.request(world, "agent");
  const asker = new AbortController();
  const abandoned = broker.request(world, "agent", "first", "auto", {}, undefined, undefined, asker.signal);
  await polls.settle();
  const live = broker.request(world, "agent");
  await polls.settle();
  asker.abort();                                                      // the first waiter's HTTP request is gone
  broker.receive(donor.c, { id: shots()[0].id, dataUrl: png }); await holding;
  await polls.look(0);                                                // the abandoned one looks: it leaves
  expect(await abandoned).toMatchObject({ ok: false, status: 499 });
  await polls.look(0);                                                // the live one looks: it is served
  expect(shots().length).toBe(2);
  broker.receive(donor.c, { id: shots()[1].id, dataUrl: png });
  expect((await live).ok).toBe(true);
});
test("a client without trustedRenderer cannot serve screenshots, roam, claim capture, or hold pinned grace (#294)", async () => {
  let time = 0;
  const { broker, worldOf, join, leave } = roamSetup({ now: () => time, sweepAfterMs: 0 });
  const lobby = worldOf("lobby"), w = worldOf("w"), other = worldOf("other");
  const untrustedRoamer = join(lobby, "untrusted-roam", { renderer: true, roam: true, spectator: true, trustedRenderer: false });
  join(other, "agentO", { tokenVerified: true });
  expect(await broker.request(other, "agentO")).toMatchObject({ ok: false, status: 503 });
  expect(untrustedRoamer.messages).toHaveLength(0);
  join(w, "agentW", { tokenVerified: true });
  const serving = join(w, "roam-serving", { renderer: true, roam: true, spectator: true, trustedRenderer: true });
  const claimer = join(w, "says-renderer", { renderer: true, spectator: true, trustedRenderer: false });
  broker.configure(claimer.c, cap);
  expect(claimer.c.capture).toBeUndefined();
  const spares = [join(lobby, "spare", { renderer: true, roam: true, spectator: true, trustedRenderer: true })];
  const sentTo = (world: string) => spares.reduce((n, r) => n + r.messages.filter((m) => m.type === "renderer-travel" && m.world === world).length, 0);
  broker.sweep();
  expect(serving.messages.some((m) => m.type === "renderer-travel")).toBe(false);
  // untrusted claimer leaving does not start a pinned renderer's grace: w is swept at once
  time = 1_000; broker.retire(claimer.c); leave(claimer.c); leave(serving.c);
  time = 2_000; spares.push(join(lobby, "spare2", { renderer: true, roam: true, spectator: true, trustedRenderer: true })); broker.sweep();
  expect(sentTo("w")).toBe(1);
  // a trusted pinned renderer holds its restart grace window
  const pinnedRend = join(other, "renderer-other", { renderer: true, spectator: true, trustedRenderer: true });
  time = 3_000; broker.retire(pinnedRend.c); leave(pinnedRend.c);
  const toOther = sentTo("other");
  time = 4_000; spares.push(join(lobby, "spare3", { renderer: true, roam: true, spectator: true, trustedRenderer: true })); broker.sweep();
  expect(sentTo("other")).toBe(toOther);
  await Bun.sleep(450);
});

// ---- Slice 1a: shared budget, priority scheduler, per-call resolution, pixel-axis parity, no bubbles ----
test("Slice 1a: generalized browser vision capability, JPEG/WebP decoding, and per-call 16:9 + budget clamp", async () => {
  const bCap = captureCapability({ version: 1, engine: "browser", scene: "world-fold", kind: "vision", gpu: true, vramMb: 512, maxWidth: 1280, maxHeight: 720, maxFps: 5, drawOnDemand: true });
  expect(bCap).toMatchObject({ version: 1, engine: "browser", scene: "world-fold", kind: "vision", gpu: true, maxWidth: 1280, maxHeight: 720, drawOnDemand: true });
  expect(captureCapability({ version: 1, engine: "browser", scene: "underwater-prototype" })).toBeUndefined();

  // Minimal valid 2x3 JPEG (SOI + SOF0[2x3] + SOS + EOI) and 4x2 VP8L WebP
  const jpgHeaderOnly = Buffer.from([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x03, 0x00, 0x02, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xd9,
  ]);
  const jpgBytes = Buffer.from([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x03, 0x00, 0x02, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00,
    0xff, 0xd9,
  ]);
  const jpgUrl = "data:image/jpeg;base64," + jpgBytes.toString("base64");
  expect(imageFromDataURL(jpgUrl)).toMatchObject({ mime: "image/jpeg", width: 2, height: 3 });
  expect(imageFromDataURL("data:image/jpeg;base64," + jpgHeaderOnly.toString("base64"))).toBeNull();
  expect(imageFromDataURL("data:image/jpeg;base64," + Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64"))).toBeNull();

  // VP8L lossless WebP encoding 4x2: width-1=3 (0x0003), height-1=1 (0x0001 << 14 = 0x4000) -> 0x00004003
  const vp8l = Buffer.alloc(25);
  vp8l.write("RIFF", 0, "ascii");
  vp8l.writeUInt32LE(25 - 8, 4);
  vp8l.write("WEBP", 8, "ascii");
  vp8l.write("VP8L", 12, "ascii");
  vp8l.writeUInt32LE(5, 16);
  vp8l[20] = 0x2f;
  vp8l.writeUInt32LE(0x00004003, 21);
  const webpUrl = "data:image/webp;base64," + vp8l.toString("base64");
  expect(imageFromDataURL(webpUrl)).toMatchObject({ mime: "image/webp", width: 4, height: 2 });

  // Broker clamps requested 3840 width (auto-derived 16:9 -> 2160) down to renderer maxWidth=1280 (720) and reports honestly
  const localBudget = createInferenceBudget({ maxWidth: 1920, maxHeight: 1080, gpu: true });
  const { broker, world, donor } = setup({ budget: localBudget });
  broker.configure(donor.c, bCap);
  const req = broker.request(world, "agent", "first", "browser", {}, undefined, undefined, undefined, { width: 3840, format: "jpeg" });
  const msg = donor.messages[0];
  expect(msg).toMatchObject({ type: "capture", width: 1280, height: 720, format: "jpeg" });
  broker.receive(donor.c, { id: msg.id, dataUrl: jpgUrl });
  const res = await req;
  expect(res).toMatchObject({
    ok: true,
    mime: "image/jpeg",
    width: 2,
    height: 3,
    requestedWidth: 3840,
    requestedHeight: 2160,
    clamped: true,
    engine: "browser",
  });
  expect((res as any).clampReasons.some((s: string) => s.includes("maxWidth=1280"))).toBe(true);
});

test("Slice 1a: shared 3-consumer GPU budget ledger, 5-tier priority scheduler, and per-agent fairness", async () => {
  let t = 0;
  const b = createInferenceBudget({ vramMb: 1000, frameBudgetMsPerSec: 200, maxActiveStreams: 2, estStreamFrameMs: 50, gpu: true, maxConcurrentJobs: 1 }, { now: () => t });
  expect(b.registerWorker({ id: "w-vis", kind: "vision", engine: "browser", gpu: true, vramMb: 600 })).toMatchObject({ ok: true });
  expect(b.registerWorker({ id: "w-voice", kind: "voice", engine: "whisper", gpu: true, vramMb: 300 })).toMatchObject({ ok: true });
  expect(b.registerWorker({ id: "w-anim", kind: "animation", engine: "neural", gpu: true, vramMb: 200 })).toMatchObject({ ok: false });

  // Priority ordering: voice (1) > on-demand (2) > per-wake (3) > stream (4) > animation (5)
  const order: string[] = [];
  let releaseBlocker!: () => void;
  const blockerGate = new Promise<void>((r) => { releaseBlocker = r; });
  const blocker = b.schedule({ consumer: "vision", tier: "vision:stream", agentId: "init", run: () => blockerGate });
  const pAnim = b.schedule({ consumer: "animation", tier: "animation", agentId: "a1", run: async () => { order.push("anim"); } });
  const pStream = b.schedule({ consumer: "vision", tier: "vision:stream", agentId: "a1", run: async () => { order.push("stream"); } });
  const pWake = b.schedule({ consumer: "vision", tier: "vision:per-wake", agentId: "a1", run: async () => { order.push("wake"); } });
  const pDemand = b.schedule({ consumer: "vision", tier: "vision:on-demand", agentId: "a1", run: async () => { order.push("demand"); } });
  const pVoice = b.schedule({ consumer: "voice", tier: "voice", agentId: "a1", run: async () => { order.push("voice"); } });
  releaseBlocker();
  await Promise.all([blocker, pAnim, pStream, pWake, pDemand, pVoice]);
  expect(order).toEqual(["voice", "demand", "wake", "stream", "anim"]);

  // Per-agent round-robin fairness within the same tier: A submits 2 jobs, B submits 1 -> A1, B1, A2
  const rrOrder: string[] = [];
  let release2!: () => void;
  const gate2 = new Promise<void>((r) => { release2 = r; });
  const b2 = b.schedule({ consumer: "vision", tier: "vision:on-demand", agentId: "seed", run: () => gate2 });
  const jA1 = b.schedule({ consumer: "vision", tier: "vision:per-wake", agentId: "alpha", run: async () => { rrOrder.push("A1"); } });
  const jA2 = b.schedule({ consumer: "vision", tier: "vision:per-wake", agentId: "alpha", run: async () => { rrOrder.push("A2"); } });
  const jB1 = b.schedule({ consumer: "vision", tier: "vision:per-wake", agentId: "beta", run: async () => { rrOrder.push("B1"); } });
  release2();
  await Promise.all([b2, jA1, jA2, jB1]);
  expect(rrOrder).toEqual(["A1", "B1", "A2"]);

  // per-wake coalescing + software-host stream refusal
  expect(b.admitPerWake("alpha", { width: 960, height: 540, format: "jpeg", coalesceMs: 2000 })).toMatchObject({ ok: true });
  t += 500;
  expect(b.admitPerWake("alpha", { width: 960, height: 540, format: "jpeg", coalesceMs: 2000 })).toMatchObject({ ok: false, code: "coalesced" });
  t += 2000;
  expect(b.admitPerWake("alpha", { width: 960, height: 540, format: "jpeg", coalesceMs: 2000 })).toMatchObject({ ok: true });

  const sw = createInferenceBudget({ gpu: false, allowSoftwareStream: false });
  expect(sw.admitStream("alpha", "commons", { width: 640, height: 360, format: "jpeg", fps: 1 })).toMatchObject({ ok: false });
  sw.configure({ allowSoftwareStream: true });
  const swOk = sw.admitStream("alpha", "commons", { width: 1280, height: 720, format: "jpeg", fps: 2 });
  expect(swOk).toMatchObject({ ok: true });
  if (swOk.ok) expect(swOk.lease).toMatchObject({ width: 640, height: 360, fps: 0.5 });

  // 3-layer resolver provenance + token estimate
  const resolved = resolveVisionConfig({
    agentSettings: { mode: "stream", presets: { stream: { width: 1920, fps: 10 } } },
    hostBudget: { gpu: true, maxWidth: 1280, maxHeight: 720, maxStreamFps: 2 },
  });
  expect(resolved.mode).toBe("stream");
  expect(resolved.active).toMatchObject({ width: 1280, height: 720, fps: 2 });
  expect(resolved.sources.presets.stream).toMatchObject({ width: "budget-clamp", fps: "budget-clamp" });
  expect(resolved.tokenEstimate.tokensPerFrame).toBe(Math.ceil((1280 * 720) / 750));
  expect(formatDeliveredSize(resolved.clamp)).toContain("clamped by host GPU budget");
  expect(estimateVisionTokens({ width: 960, height: 540, mode: "per-wake" }).tokensPerFrame).toBe(692);
});

test("Slice 1a: pixel-axis rights parity refuses over-privileged inspect or readChat renderers and skips them for unprivileged peers", async () => {
  const { broker, world, make, donor, target } = setup();
  // Wire real sight.inspects & isAdmin/log.may predicates on the mock world
  const inspectors = new Set<Client>([donor.c]);
  const chatReaders = new Set<Client>();
  (world as any).sight = { inspects: (c: Client) => inspectors.has(c) };
  (world as any).isAdmin = (c: Client) => chatReaders.has(c);

  // 1) Hidden-entity (inspect) axis: only renderer has inspect, target does not -> fail closed 403
  expect(pixelAxisOutprivileges(world, donor.c, target.c)).toContain("inspect");
  expect(await broker.request(world, "agent")).toMatchObject({ ok: false, status: 403 });
  expect(donor.messages).toHaveLength(0);

  // 2) Add an unprivileged fleet renderer -> broker automatically skips the over-privileged renderer and picks the safe one
  const safe = make("fleet-safe", { renderer: true, spectator: true, trustedRenderer: true });
  const shotP = broker.request(world, "agent");
  expect(donor.messages).toHaveLength(0);
  expect(safe.messages).toHaveLength(1);
  broker.receive(safe.c, { id: safe.messages[0].id, dataUrl: png });
  expect(await shotP).toMatchObject({ ok: true });

  // 3) Private-booth (readChat / inOut===0) axis: if safe renderer gains readChat/isAdmin while target does not -> fail closed 403
  chatReaders.add(safe.c);
  expect(pixelAxisOutprivileges(world, safe.c, target.c)).toContain("readChat");
  expect(await broker.request(world, "agent")).toMatchObject({ ok: false, status: 403 });

  // 4) When target ALSO holds readChat (e.g. world owner), safe renderer is allowed again
  chatReaders.add(target.c);
  expect(pixelAxisOutprivileges(world, safe.c, target.c)).toBeNull();
  const ownerShot = broker.request(world, "agent");
  broker.receive(safe.c, { id: safe.messages[1].id, dataUrl: png });
  expect(await ownerShot).toMatchObject({ ok: true });
});

test("Slice 1a: private-booth speech never reaches an unprivileged renderer and Nameplate draws zero bubbles under ?renderer", async () => {
  const { readFileSync } = await import("node:fs");
  const { SpeechGate } = await import("../../server/speech-gate.ts");
  const sentToRenderer: any[] = [];
  const boothState = {
    entities: {
      "@world": { c: { speech: { proximity: true, near: 3, radius: 20 } } },
      booth1: {
        c: {
          transform: { pos: [0, 0, 0], scale: [1, 1, 1] },
          zone: { shape: "box", size: [4, 3, 4] },
          "audio-volume": { inOut: 0, outIn: 0, label: "Quiet Booth" },
        },
      },
    },
  };
  const speaker = { id: "alice", actorId: "u-alice", spectator: false, lastPose: { p: [0, 0, 0] }, ws: { readyState: 1, send() {} } } as any;
  const outsider = { id: "bob", actorId: "u-bob", spectator: false, lastPose: { p: [8, 0, 0] }, ws: { readyState: 1, send() {} } } as any;
  const renderer = { id: "renderer-fleet", actorId: null, spectator: true, renderer: true, trustedRenderer: true, lastPose: null, ws: { readyState: 1, send: (s: string) => sentToRenderer.push(JSON.parse(s)) } } as any;
  const mockWorld = {
    name: "booth-world",
    clients: new Set([speaker, outsider, renderer]),
    log: { seq: 1, live: { state: () => boothState }, may: () => false },
    isAdmin: () => false,
    sight: { inspects: () => false, perceives: () => true },
    rangePosOf: (c: any) => c.lastPose?.p ?? null,
    rangePosPairOf: (c: any) => (c.lastPose?.p ? [c.lastPose.p] : []),
  } as any;
  const gate = new SpeechGate(mockWorld);
  // Speaker inside private booth (inOut=0) sends live caption + text say: neither outsider nor unprivileged bodiless renderer hears it
  expect(gate.evalSpeech("u-alice", "alice", [0, 0, 0], outsider, "text").audible).toBe(false);
  expect(gate.evalSpeech("u-alice", "alice", [0, 0, 0], renderer, "text").audible).toBe(false);
  gate.broadcastCaption(speaker, { type: "caption", id: "alice", text: "secret inside booth", utt: 1, state: "streaming" });
  expect(sentToRenderer).toHaveLength(0);
  // Behavioral Nameplate proof (I.M. review): real Nameplate draws a bubble normally and draws ZERO bubbles when CONFIG.renderer is true.
  const prevDoc = (globalThis as any).document;
  const prevGCS = (globalThis as any).getComputedStyle;
  const prevWin = (globalThis as any).window;
  const prevLS = (globalThis as any).localStorage;
  const prevLoc = (globalThis as any).location;
  const prevAdd = (globalThis as any).addEventListener;
  const fakeCtx = {
    font: "", textAlign: "left", textBaseline: "alphabetic", fillStyle: "", strokeStyle: "", lineWidth: 1, letterSpacing: "",
    measureText: (s: string) => ({ width: Math.max(8, String(s ?? "").length * 10), actualBoundingBoxAscent: 24, actualBoundingBoxDescent: 6 }),
    beginPath() {}, roundRect() {}, fill() {}, stroke() {}, fillText() {}, clearRect() {}, moveTo() {}, lineTo() {}, closePath() {}, arc() {},
  };
  (globalThis as any).document = {
    documentElement: {},
    addEventListener() {},
    removeEventListener() {},
    createElement: () => ({ width: 0, height: 0, style: {}, getContext: () => fakeCtx }),
  };
  (globalThis as any).getComputedStyle = () => ({ getPropertyValue: () => "" });
  (globalThis as any).location = { search: "", pathname: "/", origin: "http://127.0.0.1", host: "127.0.0.1", href: "http://127.0.0.1/" };
  if (!(globalThis as any).addEventListener) (globalThis as any).addEventListener = () => {};
  if (!(globalThis as any).window) (globalThis as any).window = { location: (globalThis as any).location, addEventListener() {} };
  if (!(globalThis as any).localStorage) (globalThis as any).localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  try {
    const THREE = await import("three/webgpu");
    const { mock } = await import("bun:test");
    mock.module("../../client/lib/core.js", () => ({ THREE, camera: new THREE.PerspectiveCamera() }));
    const { CONFIG } = await import("../../client/lib/base.js");
    const { Nameplate } = await import("../../client/lib/avatar/nameplate.js");
    const mkAvatar = (id: string) => ({
      id, root: new THREE.Group(), vrm: null, userScale: 1, puppetScale: 1, plateY: 0,
      _plateRest: { topY: 1.7, headY: 1.55, headR: 0.12, drop: 0.15, height: 1.7 },
      _measurePlateRest() { return this._plateRest; },
    });
    const prevRenderer = CONFIG.renderer;
    try {
      CONFIG.renderer = false;
      const normalPlate = new Nameplate(mkAvatar("alice"));
      normalPlate.say("hello room");
      expect(normalPlate.bubble).not.toBeNull();
      normalPlate.dispose();

      CONFIG.renderer = true;
      const rendererPlate = new Nameplate(mkAvatar("alice"));
      rendererPlate.say("secret inside booth");
      rendererPlate.say("streaming secret", { state: "streaming", utt: 1 });
      expect(rendererPlate.bubble).toBeNull();
      rendererPlate.dispose();
    } finally {
      CONFIG.renderer = prevRenderer;
    }
  } finally {
    (globalThis as any).document = prevDoc;
    (globalThis as any).getComputedStyle = prevGCS;
    (globalThis as any).window = prevWin;
    (globalThis as any).localStorage = prevLS;
    (globalThis as any).location = prevLoc;
    (globalThis as any).addEventListener = prevAdd;
  }
});

// ---- Slice 1b: vision MCPL tool, 3-layer store, keeper-authenticated door UI, and per-call screenshot reporting ----
test("Slice 1b: vision MCPL tool, shared persisted store, keeper-authenticated /api/vision, and honest per-call screenshot sizes", async () => {
  const { createServer } = await import("node:http");
  const { createVisionStore, handleVisionHttp } = await import("../../mcpl/vision-store.ts");
  const { handleTool } = await import("../../mcpl/tools.ts");

  const backing: Record<string, any> = {};
  let persists = 0;
  const store = createVisionStore(backing, () => { persists++; });
  const tokens: Record<string, { id: string }> = {
    "tok-alpha": { id: "alpha" },
    "tok-beta": { id: "beta" },
  };
  const fakeBudget = { gpu: true, maxWidth: 1280, maxHeight: 720, maxStreamFps: 2, activeStreams: 0, maxActiveStreams: 4, frameMsUsedPerSec: 12, frameBudgetMsPerSec: 600 };

  // 1) Spin up real HTTP server for keeper-authenticated door UI/API
  const doorSrv = createServer((req, res) => {
    if (!handleVisionHttp(req, res, {
      store,
      resolveToken: (tok) => (tok && tokens[tok] ? { auth: tokens[tok] } : {}),
      getHostBudget: async () => fakeBudget,
    })) { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((r) => doorSrv.listen(0, "127.0.0.1", r));
  const doorPort = (doorSrv.address() as any).port;
  const doorBase = `http://127.0.0.1:${doorPort}`;

  // 2) Spin up mock world HTTP server for /inference/budget and /screenshot
  const seenShotUrls: string[] = [];
  const jpgBytes = Buffer.from([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x03, 0x00, 0x02, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0xff, 0xd9,
  ]);
  const worldSrv = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const u = new URL(req.url);
      if (u.pathname === "/inference/budget") return Response.json(fakeBudget);
      if (u.pathname === "/screenshot") {
        seenShotUrls.push(u.search);
        return new Response(jpgBytes, {
          headers: {
            "content-type": "image/jpeg",
            "x-eidoverse-renderer": "browser",
            "x-eidoverse-scene": "world-fold",
            "x-eidoverse-width": "1280",
            "x-eidoverse-height": "720",
            "x-eidoverse-requested-width": u.searchParams.get("width") ?? "960",
            "x-eidoverse-requested-height": u.searchParams.get("height_px") ?? "540",
            "x-eidoverse-clamped": "1",
            "x-eidoverse-clamp-reason": "maxWidth=1280, maxHeight=720",
          },
        });
      }
      return new Response("not found", { status: 404 });
    },
  });

  try {
    // Keeper HTML page served cleanly
    const htmlRes = await fetch(`${doorBase}/settings/vision`);
    expect(htmlRes.status).toBe(200);
    expect(await htmlRes.text()).toContain("Agent Vision Settings");

    // Unauthenticated or wrong token refused (401)
    expect((await fetch(`${doorBase}/api/vision`)).status).toBe(401);
    expect((await fetch(`${doorBase}/api/vision`, { headers: { authorization: "Bearer bogus" } })).status).toBe(401);

    // Keeper of alpha updates alpha's settings via /api/vision; beta remains untouched
    const postRes = await fetch(`${doorBase}/api/vision`, {
      method: "POST",
      headers: { authorization: "Bearer tok-alpha", "content-type": "application/json" },
      body: JSON.stringify({ mode: "per-wake", presets: { "on-demand": { width: 1600 } } }),
    });
    expect(postRes.status).toBe(200);
    const postJson = await postRes.json() as any;
    expect(postJson.agentId).toBe("alpha");
    expect(postJson.resolved.mode).toBe("per-wake");
    expect(postJson.resolved.presets["on-demand"]).toMatchObject({ width: 1280, height: 720 }); // budget-clamped!
    expect(postJson.resolved.sources.presets["on-demand"].width).toBe("budget-clamp");
    expect(persists).toBe(1);

    // Invalid payload refused 400
    expect((await fetch(`${doorBase}/api/vision`, {
      method: "POST",
      headers: { authorization: "Bearer tok-alpha", "content-type": "application/json" },
      body: JSON.stringify({ mode: "bogus" }),
    })).status).toBe(400);

    // Beta's keeper sees beta's independent defaults
    const betaJson = await (await fetch(`${doorBase}/api/vision`, { headers: { authorization: "Bearer tok-beta" } })).json() as any;
    expect(betaJson.agentId).toBe("beta");
    expect(betaJson.resolved.mode).toBe("on-demand");

    // MCPL `vision` tool reads the exact same store written by the keeper UI
    const fakeAgent = { httpBase: `http://127.0.0.1:${worldSrv.port}`, world: "commons", name: "alpha", readHeaders: {} } as any;
    const ctx = {
      agent: fakeAgent,
      canPush: () => true,
      heldActivity: [],
      cursor: { caughtUpTo: null },
      getVision: () => store.get("alpha"),
      setVision: (p: unknown) => store.update("alpha", p),
    };
    const vRead = await handleTool(ctx, "vision", {});
    const vData = JSON.parse(vRead.content[0].text);
    expect(vData).toMatchObject({ ok: true, mode: "per-wake" });
    expect(vData.tokenEstimate.tokensPerFrame).toBeGreaterThan(0);
    expect(vData.hostBudget.maxWidth).toBe(1280);

    // Layer 3 per-call screenshot override uses height_px (never collides with camera framing `height` in metres)
    const shotRes = await handleTool(ctx, "screenshot", { view: "third", height: 2.1, width: 3840, format: "jpeg" });
    expect(shotRes.isError).toBeUndefined();
    expect(seenShotUrls[0]).toContain("height=2.1");
    expect(seenShotUrls[0]).toContain("width=3840");
    expect(seenShotUrls[0]).toContain("height_px=2160");
    expect(seenShotUrls[0]).toContain("format=jpeg");
    const imgBlock = shotRes.content.find((c: any) => c.type === "image");
    const txtBlocks = shotRes.content.filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n");
    expect(imgBlock?.mimeType).toBe("image/jpeg");
    expect(txtBlocks).toContain("delivered: 1280x720 image/jpeg (requested 3840x2160, clamped by host GPU budget: maxWidth=1280, maxHeight=720)");
    expect(store.get("alpha").presets?.["on-demand"]?.width).toBe(1600);

    // Software-only host refuses persisting mode:"stream" on BOTH /api/vision and `vision` tool
    fakeBudget.gpu = false;
    const swPost = await fetch(`${doorBase}/api/vision`, {
      method: "POST",
      headers: { authorization: "Bearer tok-beta", "content-type": "application/json" },
      body: JSON.stringify({ mode: "stream" }),
    });
    expect(swPost.status).toBe(400);
    expect(store.get("beta").mode).toBeUndefined();
    const swTool = await handleTool({ ...ctx, getVision: () => store.get("beta"), setVision: (p: unknown) => store.update("beta", p) }, "vision", { mode: "stream" });
    expect(swTool.isError).toBe(true);
    expect(store.get("beta").mode).toBeUndefined();
  } finally {
    worldSrv.stop(true);
    (doorSrv as any).closeAllConnections?.();
    doorSrv.close();
  }
});

// ---- Slice 1c Part 1: stream mode, world-owner stream consent, and supervised watchdog ----
test("Slice 1c Part 1: stream admission, world-owner refusal, VisionStreamController, and renderer watchdog", async () => {
  const { createRendererWatchdog } = await import("../../server/renderer-watchdog.ts");
  const { VisionStreamController } = await import("../../mcpl/vision-stream.ts");

  const localBudget = createInferenceBudget({ gpu: true, maxWidth: 1280, maxHeight: 720, maxStreamFps: 4, maxActiveStreams: 2 });
  const { broker, world, donor, target } = setup({ budget: localBudget });

  // 1) World owner disables streaming -> 403 on startStream & stream screenshot, while on-demand still works
  (world as any).log = { live: { state: () => ({ entities: { "@world": { c: { vision: { allowStream: false } } } } }) } };
  expect(broker.startStream(world, "agent", { width: 640, height: 360, fps: 1 })).toMatchObject({ ok: false, status: 403 });
  expect(await broker.request(world, "agent", "first", "auto", {}, undefined, undefined, undefined, { mode: "stream" })).toMatchObject({ ok: false, status: 403 });
  const od = broker.request(world, "agent", "first", "auto", {}, undefined, undefined, undefined, { mode: "on-demand" });
  broker.receive(donor.c, { id: donor.messages[0].id, dataUrl: png });
  expect(await od).toMatchObject({ ok: true });

  // 2) Unleased mode="stream" is refused 403 (must acquire a lease via startStream first)
  (world as any).log = { live: { state: () => ({ entities: { "@world": { c: { vision: { allowStream: true } } } } }) } };
  expect(await broker.request(world, "agent", "first", "auto", {}, undefined, undefined, undefined, { mode: "stream" })).toMatchObject({ ok: false, status: 403 });

  // 3) startStream admits a lease; superseded predecessor retire does NOT clear live socket's lease; mid-stream world owner disable clears it immediately
  const started = broker.startStream(world, "agent", { width: 640, height: 360, format: "jpeg", fps: 2 });
  expect(started).toMatchObject({ ok: true });
  expect(localBudget.activeStreams()).toHaveLength(1);

  const oldSock = { ...target.c, superseded: true, gen: 0 } as Client;
  broker.retire(oldSock, true);
  expect(localBudget.activeStreams()).toHaveLength(1);

  // Mid-stream world owner disable clears lease immediately on next stream frame request
  (world as any).log = { live: { state: () => ({ entities: { "@world": { c: { vision: { allowStream: false } } } } }) } };
  expect(await broker.request(world, "agent", "first", "auto", {}, undefined, undefined, undefined, { mode: "stream" })).toMatchObject({ ok: false, status: 403 });
  expect(localBudget.activeStreams()).toHaveLength(0);

  // Server-side per-wake coalescing fires through broker.request(..., { mode: "per-wake" })
  const pw1 = broker.request(world, "agent", "first", "auto", {}, undefined, undefined, undefined, { mode: "per-wake" });
  const pwShot = donor.messages.at(-1);
  broker.receive(donor.c, { id: pwShot.id, dataUrl: png });
  expect(await pw1).toMatchObject({ ok: true });
  expect(await broker.request(world, "agent", "first", "auto", {}, undefined, undefined, undefined, { mode: "per-wake" })).toMatchObject({ ok: false, status: 429 });

  // 4) VisionStreamController loops frames, invokes optional SFU hook, stops on 403, and releases superseded start
  const frames: any[] = [];
  const sfuEvents: any[] = [];
  const refusals: string[] = [];
  let stopCalls = 0;
  let force403 = false;
  const jpgBytes = Buffer.from([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x03, 0x00, 0x02, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0xff, 0xd9,
  ]);
  const mockFetch = (async (url: string) => {
    if (url.endsWith("/inference/stream/start")) {
      return new Response(JSON.stringify({ ok: true, lease: { width: 640, height: 360, format: "jpeg", fps: 10 } }), { status: 200 });
    }
    if (url.endsWith("/inference/stream/stop")) {
      stopCalls++;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    if (force403) return new Response("stream disabled by world owner", { status: 403 });
    return new Response(jpgBytes, {
      status: 200,
      headers: { "content-type": "image/jpeg", "x-eidoverse-width": "640", "x-eidoverse-height": "360" },
    });
  }) as unknown as typeof fetch;
  const ctrl = new VisionStreamController((f) => frames.push(f), (why) => refusals.push(why), (l) => sfuEvents.push(l), mockFetch);
  const stRes = await ctrl.start({ httpBase: "http://127.0.0.1:1", readHeaders: {}, world: "commons", follow: "agent", width: 640, height: 360, format: "jpeg", fps: 10 });
  expect(stRes.ok).toBe(true);
  await Bun.sleep(60);
  force403 = true;
  await Bun.sleep(150);
  expect(ctrl.isStreaming).toBe(false);
  expect(refusals.some((r) => r.includes("disabled"))).toBe(true);
  expect(frames.length).toBeGreaterThanOrEqual(1);
  expect(sfuEvents[0]).toMatchObject({ world: "commons", width: 640, height: 360, fps: 10 });
  expect(sfuEvents.at(-1)).toBeNull();
  expect(stopCalls).toBeGreaterThanOrEqual(1);

  // 4) Supervised renderer watchdog: restarts on outage, alerts after 60 s downtime, recovers cleanly
  let wt = 0;
  const spawned: string[] = [];
  const logs: string[] = [];
  const wd = createRendererWatchdog({
    watchedWorlds: ["commons"],
    alertAfterMs: 60_000,
    restartCooldownMs: 15_000,
    now: () => wt,
    spawnRenderer: (w) => { spawned.push(w); },
    log: (l) => { logs.push(l); },
  });
  wd.tick({ commons: 1 });
  expect(wd.status()).toMatchObject({ ok: true, alerts: [], restarts: 0 });
  wt = 10_000; wd.tick({ commons: 0 });
  expect(spawned).toEqual(["commons"]);
  expect(wd.status().alerts).toEqual([]);
  wt = 20_000; wd.tick({ commons: 0 }); // inside 15s cooldown -> no second spawn yet
  expect(spawned).toHaveLength(1);
  wt = 75_000; wd.tick({ commons: 0 }); // past 60s alert + past cooldown
  expect(spawned).toHaveLength(2);
  expect(wd.status()).toMatchObject({ ok: false, alerts: ["commons"], restarts: 2 });
  expect(logs.some((l) => l.includes("ALERT"))).toBe(true);
  wt = 80_000; wd.tick({ commons: 1 });
  expect(wd.status()).toMatchObject({ ok: true, alerts: [] });
});

// ---- Slice 1c Part 2: pluggable animation worker (targets + audio -> 15 Hz pose.xr) + Gemini Live lab dry-run ----
test("Slice 1c Part 2: IkEasingAnimWorker emits sanePose-valid 15 Hz pose.xr under shared Tier-5 budget across look_at, reach, gesture, and audio", async () => {
  const { IkEasingAnimWorker, createAnimLoop } = await import("../../mcpl/anim-worker.ts");
  const { sanePose } = await import("../../server/posecheck.ts");
  const { dispatchDirectorCall } = await import("../labs/gemini-live-lab.ts");

  const budget = createInferenceBudget({ gpu: true, maxConcurrentJobs: 1 });
  const worker = new IkEasingAnimWorker();
  expect(worker.backend).toBe("ik-easing");

  // Director calls: look_at, reach (far point clamped to arm envelope), all gestures, audio RMS, and NaN resilience
  expect(dispatchDirectorCall(worker, "look_at", { x: NaN, y: 1, z: 2 })).toMatchObject({ ok: false });
  expect(dispatchDirectorCall(worker, "reach", { hand: "left", x: "bad", y: 1, z: 2 })).toMatchObject({ ok: false });
  expect(dispatchDirectorCall(worker, "gesture", { name: "invalid_gesture" })).toMatchObject({ ok: false });
  worker.setDirectorTarget({ kind: "reach", hand: "left", worldPos: [] as any, curl: [NaN, NaN] as any });
  const nanResilient = worker.step({ pos: [NaN, 0, 0] as any, yaw: NaN }, NaN);
  expect(sanePose({ p: [0, 0, 0], yaw: 0, speed: 0, clip: "idle", xr: nanResilient })).not.toBeNull();

  expect(dispatchDirectorCall(worker, "look_at", { x: 2, y: 1.7, z: 2 })).toMatchObject({ ok: true });
  expect(dispatchDirectorCall(worker, "reach", { hand: "left", x: 10, y: 5, z: 10 })).toMatchObject({ ok: true });
  worker.feedAudioRms(0.6);

  const gestures = ["wave", "point", "open_hands", "nod", "rest"] as const;
  const emitted: any[] = [];
  for (let i = 0; i < 15; i++) {
    if (i % 3 === 0) expect(dispatchDirectorCall(worker, "gesture", { name: gestures[i / 3]!, hand: "right" })).toMatchObject({ ok: true });
    const xr = await budget.schedule({
      consumer: "animation",
      tier: "animation",
      agentId: "tycho",
      run: async () => worker.step({ pos: [0, 0, 0], yaw: 0 }, 1 / 15),
    });
    const cleaned = sanePose({ p: [0, 0, 0], yaw: 0, speed: 0, clip: "idle", xr }) as any;
    expect(cleaned).not.toBeNull();
    expect(cleaned?.xr?.h).toHaveLength(4);
    const hLen = Math.hypot(...(cleaned!.xr!.h as number[]));
    expect(Math.abs(hLen - 1)).toBeLessThan(0.01);
    expect(cleaned?.xr?.l).toHaveLength(7);
    expect(cleaned?.xr?.r).toHaveLength(7);
    expect(cleaned?.xr?.c).toHaveLength(4);
    // Clamped inside arm envelope (<= 0.78 m from shoulder [0.19, 1.38, 0])
    const lx = cleaned!.xr!.l![0]! - 0.19, ly = cleaned!.xr!.l![1]! - 1.38, lz = cleaned!.xr!.l![2]!;
    expect(Math.hypot(lx, ly, lz)).toBeLessThanOrEqual(0.8);
    emitted.push(cleaned!.xr);
  }
  expect(emitted).toHaveLength(15);

  // Verify live anim loop schedules ticks and stops cleanly (event-driven wait, not brittle sleep count)
  const loopFrames: any[] = [];
  let onDone!: () => void;
  const gotTwo = new Promise<void>((r) => { onDone = r; });
  const loop = createAnimLoop(worker, {
    hz: 25,
    agentId: "tycho",
    getBody: () => ({ pos: [0, 0, 0], yaw: 0 }),
    onPoseXr: (xr) => { loopFrames.push(xr); if (loopFrames.length >= 2) onDone(); },
    schedule: (j) => budget.schedule(j),
  });
  loop.start();
  await Promise.race([gotTwo, Bun.sleep(1500)]);
  loop.stop();
  expect(loopFrames.length).toBeGreaterThanOrEqual(2);
  expect(loop.isRunning).toBe(false);
});

test("Slice 1: server HTTP routes (/inference/budget, /inference/stream/start & stop auth, /health watchdog) and expired-lease sweep cleanup", async () => {
  // 1) Expired stream lease is pruned cleanly on sweep()
  let t = 0;
  const expBudget = createInferenceBudget({ gpu: true, streamLeaseTtlMs: 100 }, { now: () => t });
  const { broker, worldOf, join } = roamSetup({ budget: expBudget, now: () => t, sweepAfterMs: 0 });
  const w = worldOf("commons");
  join(w, "agent", { tokenVerified: true });
  expect(broker.startStream(w, "agent", { width: 640, height: 360, fps: 1 })).toMatchObject({ ok: true });
  expect(expBudget.activeStreams()).toHaveLength(1);
  t = 500;
  broker.sweep();
  expect(expBudget.activeStreams()).toHaveLength(0);

  // 2) Real server/routes.ts route() verification (catches missing imports like j/isOperator & enforces stream auth)
  const { route } = await import("../../server/routes.ts");
  const srvStub = { requestIP: () => ({ address: "127.0.0.1" }) } as any;
  const healthRes = await route(new Request("http://127.0.0.1/health"), srvStub);
  expect(healthRes.status).toBe(200);
  const healthJson = await healthRes.json() as any;
  expect(healthJson.rendererWatchdog).toBeDefined();

  const budgetRes = await route(new Request("http://127.0.0.1/inference/budget"), srvStub);
  expect([200, 401]).toContain(budgetRes.status);
  if (budgetRes.status === 200) {
    const bj = await budgetRes.json() as any;
    expect(typeof bj.maxWidth).toBe("number");
  }

  // Unauthenticated POST /inference/stream/start and /stop MUST refuse 401 (never crash with ReferenceError)
  const unauthStart = await route(new Request("http://127.0.0.1/inference/stream/start", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ world: "commons", follow: "someone" }),
  }), srvStub);
  expect(unauthStart.status).toBe(401);
  const unauthStop = await route(new Request("http://127.0.0.1/inference/stream/stop", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ world: "commons", follow: "someone" }),
  }), srvStub);
  expect(unauthStop.status).toBe(401);

  // 3) Signed-in non-operator asking GET /screenshot?follow=<someone else> (on-demand OR per-wake) gets 403 (I.M. review)
  const { hnSessions } = await import("../../server/auth.ts");
  const { worlds } = await import("../../server/world.ts");
  const { setLoadedWorlds } = await import("../../server/access.ts");
  setLoadedWorlds(() => worlds);
  const sid = "a".repeat(64);
  const wname = "shot-auth-parity-test";
  hnSessions.set(sid, { sub: "human:alice", name: "alice", scopes: ["worlds:join"], exp: Date.now() + 60_000 } as any);
  const mockAlice = { id: "alice_self", account: "human:alice", spectator: false, ws: { readyState: 1, send() {} } } as any;
  const mockImpostorName = { id: "alice", account: "human:bob", spectator: false, ws: { readyState: 1, send() {} } } as any;
  const mockImpostorAcct = { id: "human:alice", account: "human:charlie", spectator: false, ws: { readyState: 1, send() {} } } as any;
  const mockOwner = { id: "owner", account: "human:owner", spectator: false, ws: { readyState: 1, send() {} } } as any;
  worlds.set(wname, {
    name: wname,
    clients: new Set([mockAlice, mockImpostorName, mockImpostorAcct, mockOwner]),
    mod: null,
    log: { modLog: [], live: { state: () => ({ entities: { "@world": { c: { access: { join: "anyone" } } } } }) } },
  } as any);
  try {
    const otherOnDemand = await route(new Request(`http://127.0.0.1/screenshot?world=${wname}&follow=owner`, {
      headers: { cookie: `ew_sess=${sid}` },
    }), srvStub);
    if (otherOnDemand.status !== 403) throw new Error(`expected 403, got ${otherOnDemand.status}: ${await otherOnDemand.text()}`);
    expect(otherOnDemand.status).toBe(403);
    const otherPerWake = await route(new Request(`http://127.0.0.1/screenshot?world=${wname}&follow=owner&mode=per-wake`, {
      headers: { cookie: `ew_sess=${sid}` },
    }), srvStub);
    expect(otherPerWake.status).toBe(403);
    // Identity (not display name): a second client named like caller's name OR caller's account still gets 403 (I.M. / Hesperus)
    const nameCollision = await route(new Request(`http://127.0.0.1/screenshot?world=${wname}&follow=alice`, {
      headers: { cookie: `ew_sess=${sid}` },
    }), srvStub);
    expect(nameCollision.status).toBe(403);
    const acctCollision = await route(new Request(`http://127.0.0.1/screenshot?world=${wname}&follow=human%3Aalice`, {
      headers: { cookie: `ew_sess=${sid}` },
    }), srvStub);
    expect(acctCollision.status).toBe(403);
    // Own identity under a different display name is still admitted past auth
    const selfShot = await route(new Request(`http://127.0.0.1/screenshot?world=${wname}&follow=alice_self`, {
      headers: { cookie: `ew_sess=${sid}` },
    }), srvStub);
    expect(selfShot.status).not.toBe(401);
    expect(selfShot.status).not.toBe(403);

    // 4) Shared JOIN_TOKEN (key caller) is refused 403 on stream start/stop (I.M. / Hesperus ruling),
    // while keeping on-demand GET /screenshot access on keyed servers.
    // Spawn with a real JOIN_TOKEN env var so server/config.ts initializes JOIN_TOKEN at module load.
    const keyProbe = Bun.spawnSync({
      cmd: [process.execPath, "-e", `
        const { route } = await import("./server/routes.ts");
        const { worlds } = await import("./server/world.ts");
        const { setLoadedWorlds } = await import("./server/access.ts");
        setLoadedWorlds(() => worlds);
        const w = "key-stream-probe";
        const worldObj = { name: w, clients: new Set(), mod: null,
          log: { modLog: [], live: { state: () => ({ entities: { "@world": { c: { access: { join: "anyone" } } } } }) } } };
        const owner = { id: "owner", account: "human:owner", world: worldObj, spectator: false, ws: { readyState: 1, send() {} } };
        worldObj.clients.add(owner);
        worlds.set(w, worldObj);
        const srv = { requestIP: () => ({ address: "127.0.0.1" }) };
        const h = { authorization: "Bearer test-shared-door-key-557", "content-type": "application/json" };
        const start = await route(new Request("http://127.0.0.1/inference/stream/start", { method: "POST", headers: h, body: JSON.stringify({ world: w, follow: "owner" }) }), srv);
        const stop = await route(new Request("http://127.0.0.1/inference/stream/stop", { method: "POST", headers: h, body: JSON.stringify({ world: w, follow: "owner" }) }), srv);
        const od = await route(new Request("http://127.0.0.1/screenshot?world=" + w + "&follow=owner", { headers: { authorization: "Bearer test-shared-door-key-557" } }), srv);
        console.log(JSON.stringify({ start: start.status, stop: stop.status, od: od.status }));
      `],
      cwd: fileURLToPath(new URL("../..", import.meta.url)),
      env: { ...process.env, JOIN_TOKEN: "test-shared-door-key-557" },
    });
    expect(keyProbe.exitCode).toBe(0);
    const keyRes = JSON.parse(new TextDecoder().decode(keyProbe.stdout).trim().split("\n").at(-1)!);
    expect(keyRes.start).toBe(403);
    expect(keyRes.stop).toBe(403);
    expect(keyRes.od).not.toBe(401);
    expect(keyRes.od).not.toBe(403);
  } finally {
    hnSessions.delete(sid);
    worlds.delete(wname);
  }
});

test("Slice 1 live-MCPL regressions: stream/per-wake cooldown separation, server FPS & coalesce floor, monotonic margin, and renderMs accounting", async () => {
  let t = 10_000;
  const budget = createInferenceBudget(
    { gpu: true, frameBudgetMsPerSec: 600, maxActiveStreams: 2, estStreamFrameMs: 40, minPerWakeCoalesceMs: 500 },
    { now: () => t, workWindowMs: 5000 },
  );
  const { broker, world, donor } = setup({ cooldownMs: 2000, timeoutMs: 12_000, settleMarginMs: 2_000, now: () => t, queueMs: 5000, budget });

  // 1) Stream lease: 2 fps frames bypass 2000ms on-demand cooldown, enforce lease format, reject >fps spam (429), and keep monotonic wait > 0
  const lease = broker.startStream(world, "agent", { width: 320, height: 180, format: "jpeg", fps: 2 });
  expect(lease.ok).toBe(true);
  const s1 = broker.request(world, "agent", "first", "auto", {}, undefined, 2000, undefined, { width: 320, height: 180, format: "png", mode: "stream" });
  expect(donor.messages.length).toBe(1);
  expect(donor.messages[0].format).toBe("jpeg"); // lease format enforced over caller format
  expect(donor.messages[0].wait).toBe(900); // waitMs=1500, margin=floor(1500*0.4)=600 -> 900
  broker.receive(donor.c, { id: donor.messages[0].id, dataUrl: png, renderMs: 35 });
  expect(await s1).toMatchObject({ ok: true });

  // Too-fast stream pull (100ms < 425ms for 2 fps) -> 429 rate refusal
  t += 100;
  const sSpam = await broker.request(world, "agent", "first", "auto", {}, undefined, 2000, undefined, { width: 320, height: 180, format: "jpeg", mode: "stream" });
  expect(sSpam).toMatchObject({ ok: false, status: 429 });

  // Higher-priority on-demand immediately after a stream frame is NOT stalled by the stream's timestamp (no priority inversion)
  const odAfterStream = broker.request(world, "agent", "first", "auto", {}, undefined, 3000);
  const odStreamMsg = donor.messages.at(-1);
  expect(odStreamMsg.id).not.toBe(donor.messages[0].id);
  expect(odStreamMsg.wait).toBe(1500); // waitMs=2500, margin=1000 -> 1500 (strictly monotonic with waitMs=1500 -> 900)
  broker.receive(donor.c, { id: odStreamMsg.id, dataUrl: png, renderMs: 35 });
  expect(await odAfterStream).toMatchObject({ ok: true });

  t += 400; // 500ms since s1 -> 2 fps admitted cleanly
  const s2 = broker.request(world, "agent", "first", "auto", {}, undefined, 3500, undefined, { width: 320, height: 180, format: "jpeg", mode: "stream" });
  const s2Msg = donor.messages.at(-1);
  expect(s2Msg.wait).toBe(1800); // waitMs=3000, margin=1200 -> 1800 (strictly monotonic!)
  broker.receive(donor.c, { id: s2Msg.id, dataUrl: png, renderMs: 35 });
  expect(await s2).toMatchObject({ ok: true });
  broker.stopStream(world, "agent");

  // 2) Cold settle wait (3000ms elapsed, 40ms actual renderMs) must NOT falsely saturate 600ms/s GPU budget
  t += 2500;
  const od = broker.request(world, "agent", "first", "auto", {}, undefined, 10_000);
  const odMsg = donor.messages.at(-1);
  t += 3000;
  broker.receive(donor.c, { id: odMsg.id, dataUrl: png, renderMs: 40 });
  expect(await od).toMatchObject({ ok: true });
  expect(budget.frameMsUsedPerSec(t)).toBeLessThan(100);

  // 3) per-wake immediately after on-demand succeeds, honors custom coalesceMs (1000ms), and refuses caller bypass with coalesceMs=0
  const pw1 = broker.request(world, "agent", "first", "auto", {}, undefined, 5000, undefined, { width: 320, height: 180, format: "jpeg", mode: "per-wake", coalesceMs: 1000 });
  const pw1Msg = donor.messages.at(-1);
  expect(pw1Msg.id).not.toBe(odMsg.id);
  broker.receive(donor.c, { id: pw1Msg.id, dataUrl: png, renderMs: 30 });
  expect(await pw1).toMatchObject({ ok: true });

  t += 200; // Caller tries to bypass prior 1000ms window AND server 500ms floor with coalesceMs=0 -> 429
  const pwBypass = await broker.request(world, "agent", "first", "auto", {}, undefined, 5000, undefined, { width: 320, height: 180, format: "jpeg", mode: "per-wake", coalesceMs: 0 });
  expect(pwBypass).toMatchObject({ ok: false, status: 429 });

  t += 900; // 1100ms total (> 1000ms custom coalesce, < 2000ms default) -> admitted!
  const pw2 = broker.request(world, "agent", "first", "auto", {}, undefined, 5000, undefined, { width: 640, height: 360, format: "png", mode: "per-wake", coalesceMs: 0 });
  const pw2Msg = donor.messages.at(-1);
  expect(pw2Msg.id).not.toBe(pw1Msg.id);
  broker.receive(donor.c, { id: pw2Msg.id, dataUrl: png, renderMs: 40 });
  expect(await pw2).toMatchObject({ ok: true });

  t += 200; // Even after coalesceMs=0 request, server minPerWakeCoalesceMs=500 floor holds -> 429
  const pwFloor = await broker.request(world, "agent", "first", "auto", {}, undefined, 5000, undefined, { width: 640, height: 360, format: "png", mode: "per-wake", coalesceMs: 0 });
  expect(pwFloor).toMatchObject({ ok: false, status: 429 });
});
