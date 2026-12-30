/**
 * The door's own body state: a tracks loop and treading water, a walk carried
 * across a rejoin, and water read at every point of a stride.
 *
 * Run: bun test/mcpl/mcpl-body-test.ts
 *
 * The first rows run on a bare WorldAgent (no world). The walk rows join a
 * stand-in world on a WebSocket, which then drops the connection, so the
 * rejoin is the agent's own: its snapshot resumes the walk.
 */
import { WorldAgent } from "../../mcpl/agent.ts";
import { noWorldUrl } from "../harness/no-world.ts";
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

{
  // G2-053: the inbox keeps its newest lines, not every line of the visit, and look's unread cursor moves with a trim
  const ag: any = new WorldAgent({ name: "listener", world: "w", url: noWorldUrl() });
  const { INBOX_MAX } = await import("../../mcpl/agent-senses.ts");
  const hear = (n: number, from: number) => { for (let i = 0; i < n; i++) ag.senses.hearSay({ seq: from + i, ts: from + i, actor: "Ann", args: { text: `line ${from + i}` } }, false); };
  const N = 5000;   // more than INBOX_MAX
  hear(10, 0); ag.look(); hear(N, 10); ag.tick();
  check("the inbox is trimmed to its newest INBOX_MAX lines (G2-053)", ag.inbox.length < N && ag.inbox.length === INBOX_MAX && ag.inbox.at(-1)?.text === `line ${N + 9}`, `${ag.inbox.length} lines`);
  const first = String(ag.look()).split("\n").filter((l: string) => /^  ⟨Ann⟩: «line /.test(l));
  hear(3, N + 10); ag.tick();
  const next = String(ag.look()).split("\n").filter((l: string) => /^  ⟨Ann⟩: «line /.test(l));
  check("...and look's unread lines are still the newest, then only what came since", first.at(-1) === `  ⟨Ann⟩: «line ${N + 9}»` && next.join() === [0, 1, 2].map((i) => `  ⟨Ann⟩: «line ${N + 10 + i}»`).join(), `${first.at(-1)} / ${next.join(" | ")}`);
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
