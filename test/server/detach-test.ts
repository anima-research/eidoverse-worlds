// test/server/detach-test.ts — server/detach.ts rejection containment & error-handler isolation.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/server/detach-test.ts
import { detach } from "../../server/detach.ts";
import { suite } from "../gate/suite.ts";

const S = suite("detach");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

const loose: unknown[] = [];
const onLoose = (e: unknown) => loose.push(e);
process.on("unhandledRejection", onLoose);
const err = console.error;
const turn = () => new Promise((r) => setImmediate(r));
try {
  const logged: unknown[][] = [];
  console.error = (...a: unknown[]) => { logged.push(a); };
  try {
    detach(Promise.reject(new Error("boom")), "label-a");
    detach((async () => { await turn(); throw new Error("later"); })(), "label-b");
    detach(Promise.resolve(1), "label-c");
    await turn(); await turn(); await turn();
  } finally { console.error = err; }

  check("a rejection through detach is not an unhandled rejection", loose.length === 0, String(loose[0] ?? ""));
  check("...and is logged under its label", logged.some((a) => a[0] === "[label-a]" && String(a[1]).includes("boom")) && logged.some((a) => a[0] === "[label-b]"), JSON.stringify(logged.map((a) => String(a[0]))));
  check("a promise that resolves logs nothing", !logged.some((a) => a[0] === "[label-c]"));

  const told: string[] = []; const logged2: unknown[][] = [];
  console.error = (...a: unknown[]) => { logged2.push(a); };
  try {
    detach(Promise.reject(new Error("door unreadable")), "join", (e) => told.push(`refused: ${(e as Error).message}`));
    detach(Promise.resolve("fine"), "join", () => told.push("wrongly refused"));
    detach(Promise.reject(new Error("again")), "join", () => { throw new Error("the socket is gone"); });
    await turn(); await turn(); await turn();
  } finally { console.error = err; }
  check("D2 a failure's handler runs once, with the error (the joiner is sent a refusal), and only on failure", told.length === 1 && told[0] === "refused: door unreadable", told);
  check("D2b ...a handler that itself throws is logged too, never an unhandled rejection", loose.length === 0 && logged2.some((a) => String(a[1]).includes("socket is gone")), JSON.stringify(logged2.map((a) => String(a[1]))));
} finally {
  console.error = err;
  process.off("unhandledRejection", onLoose);
}

S.done();
