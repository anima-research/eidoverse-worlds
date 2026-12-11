// shared/wingfold.js — the per-avatar folded-wing pose: what a rig may say, and every way of saying it wrong falling
// back to the shared fold. No renderer, no three: the parser is plain data (the renderer side is in client/avatar-test).
//   bun test/shared/wingfold-test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { suite } from "../gate/suite.ts";
import { readWingFoldEntry, resolveWingFold, WING_FOLD_KEY, WING_FOLD_MAX_BONES } from "../../shared/wingfold.js";
import { WING_RE } from "../../shared/flightbody.js";

const { check, done } = suite("wingfold");
const NAMES = ["L_Wing_Upper", "L_Wing_Upper_1", "L_Wing_Upper_2", "L_Wing_Lower", "L_Wing_Lower_1", "L_Wing_Lower_2",
  "R_Wing_Upper", "R_Wing_Upper_1", "R_Wing_Upper_2", "R_Wing_Lower", "R_Wing_Lower_1", "R_Wing_Lower_2"];
const Q = [0.1, 0.2, 0.3, Math.sqrt(1 - 0.14)];
const entry = (q: unknown = Q, over: Record<string, unknown> = {}) => ({ [WING_FOLD_KEY]: { version: 1, space: "bone-local-delta", q, ...over } });
const body = (f: (n: string) => unknown) => NAMES.map((n) => [n, f(n)] as [string, unknown]);

// a rig that says nothing is the shared fold, silently
{
  const r = resolveWingFold(body(() => ({})));
  check("no fold data anywhere -> legacy, no complaint", r.source === "legacy" && r.bones === null && r.reason === "", r);
  check("undefined / non-object extras read as no data", resolveWingFold(body(() => undefined)).reason === "" &&
    resolveWingFold(body(() => 7)).reason === "");
  check("unrelated extras (Blender custom properties) are not fold data", resolveWingFold(body(() => ({ limit_min_x: 1 }))).source === "legacy");
}
// a rig that says it everywhere, correctly, gets its own
{
  const r = resolveWingFold(body(() => entry()));
  check("valid entry on all twelve -> custom", r.source === "custom" && r.bones?.size === 12, r.reason);
  check("...each one normalised", [...(r.bones?.values() ?? [])].every((q) => Math.abs(Math.hypot(...q) - 1) < 1e-12));
  const un = resolveWingFold(body(() => entry([0, 0, 0, 1.3])));
  check("a slightly unnormalised q is normalised, not refused", un.source === "custom" && Math.abs(un.bones!.get("L_Wing_Upper")![3] - 1) < 1e-12);
  check("unknown keys inside an entry are ignored", resolveWingFold(body(() => entry(Q, { note: "x", authored: "blender" }))).source === "custom");
}
// every malformed shape falls back, with a reason
const BAD: [string, (n: string) => unknown][] = [
  ["unknown version", () => entry(Q, { version: 2 })],
  ["version as a string", () => entry(Q, { version: "1" })],
  ["unknown space", () => entry(Q, { space: "world" })],
  ["q of length 3", () => entry([0, 0, 1])],
  ["q of length 5", () => entry([0, 0, 0, 1, 0])],
  ["q with NaN", () => entry([NaN, 0, 0, 1])],
  ["q with Infinity", () => entry([Infinity, 0, 0, 1])],
  ["q with a string", () => entry(["0", 0, 0, 1])],
  ["q zero-length", () => entry([0, 0, 0, 0])],
  ["q far from unit", () => entry([0, 0, 0, 9])],
  ["entry not an object", () => ({ [WING_FOLD_KEY]: "folded" })],
  ["entry an array", () => ({ [WING_FOLD_KEY]: [0, 0, 0, 1] })],
  ["entry null", () => ({ [WING_FOLD_KEY]: null })],
  ["one bad node among good ones", (n) => n === "R_Wing_Lower_2" ? entry([NaN, 0, 0, 1]) : entry()],
  ["data on only some wing nodes", (n) => n.startsWith("L_") ? entry() : {}],
];
for (const [label, f] of BAD) {
  const r = resolveWingFold(body(f));
  check(`malformed: ${label} -> legacy with a reason`, r.source === "legacy" && r.bones === null && r.reason.length > 0, r.reason);
}
// the hook cannot reach a bone that is not a wing
{
  check("a non-wing name is refused even with a perfect entry", "error" in (readWingFoldEntry("J_Bip_C_Head", entry()) as object));
  check("...including names that only contain the pattern",
    ["xL_Wing_Upper", "L_Wing_Upper_x", "L_Wing_Upperx", "J_Bip_L_Wing_Upper"].every((n) => !WING_RE.test(n) && "error" in (readWingFoldEntry(n, entry()) as object)));
  const r = resolveWingFold([...body(() => entry()), ["J_Bip_C_Head", entry()]]);
  check("a non-wing node handed in among the wings refuses the whole table", r.source === "legacy", r.reason);
}
// size cap
{
  const many = Array.from({ length: WING_FOLD_MAX_BONES + 1 }, (_, i) => [`L_Wing_Upper_${i}`, entry()] as [string, unknown]);
  check(`more than ${WING_FOLD_MAX_BONES} wing nodes -> legacy`, resolveWingFold(many).source === "legacy");
  const deep = Array.from({ length: 16 }, (_, i) => [i ? `L_Wing_Upper_${i}` : "L_Wing_Upper", entry()] as [string, unknown]);
  check("deeper chains under the cap are fine", resolveWingFold(deep).source === "custom");
}
// a real rig's data (sable_winged_v02.vrm) as a deterministic fixture
{
  const fx = JSON.parse(readFileSync(join(import.meta.dir, "..", "fixtures", "sable-wing-fold-v1.json"), "utf8"));
  const r = resolveWingFold(Object.entries(fx.nodes));
  check("fixture: sable's twelve-bone fold resolves as custom", r.source === "custom" && r.bones?.size === 12, r.reason);
  const ang = (q: number[]) => 2 * Math.acos(Math.min(1, Math.abs(q[3]))) * 180 / Math.PI;
  check("fixture: the distal bones fold too (accordion), not only the roots",
    ["L_Wing_Upper_1", "L_Wing_Upper_2", "L_Wing_Lower_1", "L_Wing_Lower_2"].every((n) => ang(r.bones!.get(n)!) > 90),
    NAMES.map((n) => `${n}=${ang(r.bones!.get(n)!).toFixed(0)}°`).join(" "));
  const mirror = NAMES.filter((n) => n.startsWith("L_")).every((n) => {
    const a = r.bones!.get(n)!, b = r.bones!.get("R" + n.slice(1))!;
    return Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] + b[1]) < 1e-6 && Math.abs(a[2] + b[2]) < 1e-6 && Math.abs(a[3] - b[3]) < 1e-6;
  });
  check("fixture: left and right are mirror images (x, -y, -z, w)", mirror);
  const exact = Object.entries(fx.nodes).every(([n, e]: [string, any]) => {
    const raw = e[WING_FOLD_KEY].q, len = Math.hypot(...raw), got = r.bones!.get(n)!;
    return raw.every((v: number, i: number) => Math.abs(v / len - got[i]) < 1e-12);
  });
  check("fixture: each parsed q is the fixture's own components, normalised (no conjugate, no reorder)", exact);
}
// no data at all is silent whatever the count; data with too many nodes is refused
{
  const many = Array.from({ length: WING_FOLD_MAX_BONES + 1 }, (_, i) => [`L_Wing_Upper_${i}`, {}] as [string, unknown]);
  const r = resolveWingFold(many);
  check(`more than ${WING_FOLD_MAX_BONES} wing nodes and no fold data -> legacy, no complaint`, r.source === "legacy" && r.reason === "", r.reason);
}
// a reason never carries an unbounded value
{
  const r = resolveWingFold(body(() => entry(Q, { version: "x".repeat(5000) })));
  check("a huge malformed version -> legacy with a short reason", r.source === "legacy" && r.reason.length < 120, r.reason.length);
  const o = resolveWingFold(body(() => entry(Q, { space: { a: "y".repeat(5000) } })));
  check("an object as space -> legacy with a short reason", o.source === "legacy" && o.reason.length < 120, o.reason);
}
// two wing nodes with one name are ambiguous
{
  const dup = [...body(() => entry()), ["L_Wing_Upper", entry([0, 0, 1, 0])] as [string, unknown]];
  const r = resolveWingFold(dup);
  check("a repeated wing-node name -> legacy with a reason", r.source === "legacy" && /more than one/.test(r.reason), r.reason);
}
done();
