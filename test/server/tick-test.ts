// test/server/tick-test.ts — server/tick.ts cadence, isolation, and gauges.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/server/tick-test.ts
import { registerSystem, startTick, tickStats, beat } from "../../server/tick.ts";
import { until } from "../gate/wait.ts";
import { suite } from "../gate/suite.ts";

const S = suite("tick");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

let fast = 0, slow = 0, after = 0;
registerSystem({ name: "fast", everyMs: 20, fn: () => { fast++; } });
registerSystem({ name: "bomb", everyMs: 20, fn: () => { throw new Error("boom"); } });
registerSystem({ name: "after-bomb", everyMs: 20, fn: () => { after++; } });
registerSystem({ name: "slow", everyMs: 150, fn: () => { slow++; } });
const T0 = 1_000_000;
for (let k = 1; k <= 20; k++) beat(T0 + 20 * k);
const st = tickStats();
const by = Object.fromEntries(st.systems.map((s) => [s.name, s]));

check("base cadence runs the fast system on every beat", fast === 20, `fast=${fast} in 20 beats`);
check("coarse cadence rides the accumulator: at least 150 ms apart (beats 1, 9 and 17)", slow === 3, `slow=${slow} in 400ms at 150ms`);
check("a throwing system never stops its neighbors", after === fast, `after-bomb=${after} vs fast=${fast}`);
check("the throw is recorded, not swallowed", by.bomb.errors === 20 && by.bomb.lastError!.includes("boom"), JSON.stringify(by.bomb));
check("healthy systems carry no lastError", by.fast.lastError === null);
check("gauges measure", by.fast.runs === fast && by.fast.worstMs >= 0, JSON.stringify(by.fast));
startTick(20);
check("startTick drives the beat on its interval", await until("a real beat runs the fast system", () => fast > 20, { ms: 2000 }));
check("double start refuses", (() => { try { startTick(20); return false; } catch { return true; } })());

S.done();
