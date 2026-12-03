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
// SWEEP-3 S1: the sky stores its system (the basic sky for weak GPUs) and its colours again; an unknown system is refused
{ const sk = W.send({ verb: "sky", args: { system: "skymesh", colors: { cloud: [1, 0.72, 0.55], star: [1, 0.8, 0.6] } } });
  const c = W.state().entities["@world"]?.c.sky;
  check("sky {system: 'skymesh', colors} is stored", sk?.ok === true && c?.system === "skymesh" && JSON.stringify(c?.colors?.cloud) === "[1,0.72,0.55]", { sk, c });
  const bad = W.send({ verb: "sky", args: { system: "ringworld" } });
  check("…and a system that isn't one is refused", bad?.ok === false, bad); }
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
