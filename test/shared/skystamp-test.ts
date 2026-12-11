// skystamp-test — the sky's provenance survives the real authority (#260 review I286).
// The authority stores @world.sky without seq/by (a value doesn't carry its own log position; the log does), so the
// replica names the last live entry that wrote it and the agent stamps the view with it: a forecast boundary still reads
// "policy sky seq N by <who>", as skywatch-test requires of the serverless path. That is the sky's last writer, not
// necessarily the forecast's author; an agent that joined from a snapshot has no stamp yet ("?").
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/shared/skystamp-test.ts
import "../harness/fixture-ids.ts";
import { scratchWorld } from "../harness/scratchworld.ts";
import { makeReplica, wireState } from "../../shared/protocol/replica.js";
import { effectiveSky } from "../../shared/forecast.js";
import { WorldAgent } from "../../mcpl/agent.ts";
import { noWorldUrl } from "../harness/no-world.ts";

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail: unknown = "") => {
  if (ok) { pass++; console.log(`  ok  ${name}`); } else { fail++; console.log(`FAIL  ${name} — ${JSON.stringify(detail)}`); }
};
const W = scratchWorld("skystamp").seed({});
const r = makeReplica(); r.adopt(JSON.parse(JSON.stringify({ dialect: "eidoverse-log", v: 4, state: wireState(W.state()), seq: W.entries().length - 1 })));
const from = W.entries().length;
const res = W.send({ verb: "sky", args: { forecast: { seed: 7, states: ["clear", "rain"], dwell: [300, 900], transition: 20 } } });
check("(setup) the owner sets a forecast", res?.ok === true, res);
const got = r.ingest(JSON.parse(JSON.stringify(W.entries().slice(from))), from);
const stored = r.st.entities["@world"]?.c.sky;
check("the stored value carries no seq/by (the log does)", !!stored?.forecast && stored.forecast.seq === undefined && stored.forecast.by === undefined
  && stored.seq === undefined && stored.by === undefined, stored);
check("the replica names the entry that wrote the sky: its seq and who", Number.isInteger(got.sky?.seq) && typeof got.sky?.by === "string" && got.sky.by.length > 0, got.sky);
const eff = effectiveSky(stored, Date.now());
check("the forecast is live from that value (so the stamp is what names it)", eff.source === "forecast", eff.source);
// G3-003: `clock` names only the entries that changed the effective clock; a weather write rebases a rated clock without changing it
{ const at = W.entries().length;
  const set = W.send({ verb: "sky", args: { hours: 6, rate: 24 } });
  const setGot = r.ingest(JSON.parse(JSON.stringify(W.entries().slice(at))), at);
  const at2 = W.entries().length;
  const wet = W.send({ verb: "weather", args: { weather: "rain" } });
  const wetGot = r.ingest(JSON.parse(JSON.stringify(W.entries().slice(at2))), at2);
  check("a clock write is named as both the sky's and the clock's last change", set?.ok === true && !!setGot.clock && setGot.clock?.seq === setGot.sky?.seq, setGot);
  check("a weather write is the sky's last writer but not the clock's", wet?.ok === true && Number.isInteger(wetGot.sky?.seq) && wetGot.clock === undefined, wetGot); }
// G3-003 on the agent's own wiring (mcpl/agent.ts: its snapshot and its log messages, through its socket handler): a weather
// write after a clock with an uneven rate and hours leaves look()'s effectiveClock naming the clock's entry
{ const RealWS = globalThis.WebSocket;
  class FakeWS { readyState = 1; onopen: any; onclose: any; onmessage: any; onerror: any; send() {} close() {} }
  (globalThis as any).WebSocket = FakeWS;
  const ag: any = new WorldAgent({ url: noWorldUrl(), name: "watcher", world: "skystamp" });
  ag.connect().catch(() => {});
  (globalThis as any).WebSocket = RealWS;
  const base = W.entries().length - 1;
  await ag.ws.onmessage({ data: JSON.stringify({ type: "snapshot", present: [], dialect: "eidoverse-log", v: 4, state: wireState(W.state()), seq: base }) });
  const deliver = async (from: number) => { await ag.ws.onmessage({ data: JSON.stringify({ type: "log", from, entries: W.entries().slice(from) }) }); };
  const c0 = W.entries().length;
  const set = W.send({ verb: "sky", args: { hours: 6.37, rate: 17.5 } });
  await deliver(c0);
  const w0 = W.entries().length;
  const wet = W.send({ verb: "weather", args: { weather: "rain" } });
  await deliver(w0);
  ag.look();
  const ck = ag.worldInfo?.sky?.effectiveClock;
  check("the agent's own log handling: after a weather write, look()'s effectiveClock names the clock's entry (rate 17.5, hours 6.37)",
    set?.ok === true && wet?.ok === true && ag.replica?.active && ck?.mode === "rated" && ck?.rate === 17.5 && ck?.seq >= c0 && ck?.seq < w0 && typeof ck?.by === "string" && ck.by.length > 0 && ag.senses.skyStamp?.seq >= w0,
    { ck, stamp: ag.senses.skyStamp, c0, w0 });
  // a fresh snapshot (a travel, or a resync after a disconnect) starts the stamps over: they named entries of the old view
  await ag.ws.onmessage({ data: JSON.stringify({ type: "snapshot", present: [], dialect: "eidoverse-log", v: 4, state: wireState(W.state()), seq: W.entries().length - 1 }) });
  ag.look();
  const fresh = ag.worldInfo?.sky?.effectiveClock;
  check("a fresh snapshot clears the clock and sky stamps: look() names no clock editor it didn't see in this view (#440 review 17)",
    fresh?.mode === "rated" && fresh?.seq === undefined && fresh?.by === undefined && ag.senses.skyStamp === null && ag.senses.clockStamp === null,
    { fresh, sky: ag.senses.skyStamp, clock: ag.senses.clockStamp });
  // #440 round 2 (bot 16): once the world has no sky, look() reports none (no old effectiveClock, seq or by left behind)
  const d0 = W.entries().length;
  const gone = W.send({ verb: "delete", args: { id: "@world", component: "sky" } });
  await deliver(d0);
  ag.look();
  check("after the world's sky is deleted, look() reports no sky, not the old one with its clock author",
    gone?.ok === true && ag.worldInfo?.sky === undefined, { gone, sky: ag.worldInfo?.sky });
  ag.close?.(); }
// SWEEP-3 S1: the sky stores its system (the basic sky for weak GPUs) and its colours again; an unknown system is refused
{ const sk = W.send({ verb: "sky", args: { system: "skymesh", colors: { cloud: [1, 0.72, 0.55], star: [1, 0.8, 0.6] } } });
  const c = W.state().entities["@world"]?.c.sky;
  check("sky {system: 'skymesh', colors} is stored", sk?.ok === true && c?.system === "skymesh" && JSON.stringify(c?.colors?.cloud) === "[1,0.72,0.55]", { sk, c });
  const bad = W.send({ verb: "sky", args: { system: "ringworld" } });
  check("…and a system that isn't one is refused", bad?.ok === false, bad); }
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
