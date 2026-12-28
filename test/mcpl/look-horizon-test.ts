// test/mcpl/look-horizon-test.ts — bounded look() horizon & 64 m patch summaries for huge worlds.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/mcpl/look-horizon-test.ts
import { noWorldUrl } from "../harness/no-world.ts";
import { WorldAgent } from "../../mcpl/agent.ts";
import { LOOK_HORIZON_M, LOOK_DETAIL_CAP, LOOK_LANDMARK_CAP, LOOK_PATCH_CAP } from "../../mcpl/agent-senses.ts";
import { suite } from "../gate/suite.ts";

const S = suite("look-horizon");
const check = (name: string, cond: unknown, detail?: unknown) => S.check(name, cond, detail);

function addThing(ag: any, id: string, pos: [number, number, number], extra: Record<string, unknown> = {}) {
  const rec = { id, model: "crate.glb", pos, q: [0, 0, 0, 1], yaw: 0, scale: 1, ...extra };
  ag.entities.set(id, rec);
  (ag.st.entities as any)[id] = rec;
}

// ---- 1. Small & commons-shaped worlds (<= LOOK_DETAIL_CAP) list everything individually, unchanged ----
{
  const ag: any = new WorldAgent({ url: noWorldUrl(), name: "scout" });
  addThing(ag, "near-crate", [5, 0, 0], { label: "near crate" });
  addThing(ag, "far-post", [0, 0, -400], { label: "distant post" });
  const out = ag.look();
  check("small world lists both near and 400m far things individually without summarizing",
    out.includes("[near-crate]") && out.includes("[far-post]") && !out.includes("Further off"),
    out);
  ag.close();
}
{
  // Commons-shaped: 119 things all within 64 m — every single one listed individually
  const ag: any = new WorldAgent({ url: noWorldUrl(), name: "resident" });
  for (let i = 0; i < 119; i++) {
    addThing(ag, `commons-${i}`, [(i % 12) * 4 - 22, 0, Math.floor(i / 12) * 4 - 18]);
  }
  const out = ag.look();
  const listed = out.split("\n").filter((l) => l.startsWith("  - [commons-")).length;
  check("commons-shaped world (119 things within 64 m) lists all 119 individually with no summary",
    listed === 119 && !out.includes("Further off") && !out.includes("more things"),
    { listed });
  ag.close();
}

// ---- 2. Huge 2 km world (10,000 things) produces bounded, readable output by 64 m patch & place ----
{
  const ag: any = new WorldAgent({ url: noWorldUrl(), name: "scout" });
  ag.replica = {
    st: {
      entities: {
        "@world": {
          c: {
            places: {
              market: { label: "the market", min: [-30, 0, -430], max: [30, 20, -370] },
              harbour: { label: "Harbour Quay", at: [270, 0, 70] },
              overlook: { label: "North Overlook", at: [10, 0, -100] },
            },
          },
        },
      },
    },
  };

  // 4 near things (<= 64 m)
  const nearIds = ["bench-1", "lamp-1", "sign-1", "fountain-1"];
  nearIds.forEach((id, i) => addThing(ag, id, [4 + i * 3, 0, -2], { label: id }));

  // 2 far landmarks (large scale / structure) that should stay individually visible
  addThing(ag, "clock-tower", [0, 0, -350], { label: "Clock Tower", scale: 35, scale3: [12, 50, 12] });
  addThing(ag, "grand-hall", [150, 0, 0], { label: "Grand Hall", scale: 3, structure: { floors: 2, cells: [] } });

  // 340 things in "the market" (~400 m N, inside one 64 m patch [0..64, -448..-384])
  for (let i = 0; i < 340; i++) {
    addThing(ag, `mkt-${i}`, [2 + (i % 20), 0, -420 + Math.floor(i / 20)]);
  }
  // 120 things at "Harbour Quay" (~276 m E, in the same 64 m patch as [270, 0, 70])
  for (let i = 0; i < 120; i++) {
    addThing(ag, `harb-${i}`, [260 + (i % 15), 0, 65 + Math.floor(i / 15)]);
  }
  // 18 unnamed things ~180 m SW
  for (let i = 0; i < 18; i++) {
    addThing(ag, `sw-${i}`, [-130 - (i % 6), 0, 130 + Math.floor(i / 6)]);
  }
  // Single-thing far patches: one unnamed, one in a named place — should name what the thing is
  addThing(ag, "lone-post", [-100, 0, 10], { label: "distant post" });
  addThing(ag, "spyglass", [12, 0, -96], { label: "brass spyglass" });
  // Remaining things scattered across 2 km (many 64 m patches)
  const remaining = 10_000 - (nearIds.length + 2 + 340 + 120 + 18 + 2);
  for (let i = 0; i < remaining; i++) {
    const gx = (i % 20) - 10;       // -10..9 -> -1000..900 m
    const gz = Math.floor(i / 20) % 20 - 10;
    const x = gx * 100 + (gx >= 0 ? 150 : -150);
    const z = gz * 100 + (gz >= 0 ? 150 : -150);
    addThing(ag, `far-${i}`, [x, 0, z]);
  }

  const t0 = performance.now();
  const out = ag.look();
  const ms = performance.now() - t0;
  const lines = out.split("\n");
  const farTotal = 10_000 - nearIds.length - 2;

  check("10,000-thing 2 km world header reports full entity count", out.includes("Things (10000):"));
  check("all near things are listed individually", nearIds.every((id) => out.includes(`[${id}]`)));
  check("large far landmarks stay listed individually",
    out.includes("[clock-tower]") && out.includes('«Clock Tower»') && out.includes("[grand-hall]"));
  check("ordinary far things are not dumped individually",
    !out.includes("[mkt-0]") && !out.includes("[harb-0]") && !out.includes("[far-0]"));
  check("far section reports exact summarized count and how to inspect",
    out.includes(`Further off (>${LOOK_HORIZON_M}m, ${farTotal} things by ${LOOK_HORIZON_M}m patch`)
    && out.includes("hierarchy {filter}"));
  check("named places label their 64 m patch lines with count, distance and direction",
    /«the market»: 340 things, ~\d+m N/.test(out) && /«Harbour Quay»: 120 things, ~\d+m E/.test(out),
    lines.filter((l) => l.includes("market") || l.includes("Harbour")).join(" | "));
  check("unnamed far patch reports distance, direction and count",
    /~\d+m SW: 18 things/.test(out),
    lines.filter((l) => l.includes("SW")).join(" | "));
  check("single-thing far patches name the thing by id and label (with or without a named place)",
    /~\d+m W: \[lone-post\] «distant post»/.test(out)
    && /«North Overlook»: \[spyglass\] «brass spyglass», ~\d+m N/.test(out),
    lines.filter((l) => l.includes("lone-post") || l.includes("spyglass")).join(" | "));
  check("excess patches roll into a single tail line and keep output bounded and fast",
    out.includes("more things across") && lines.length <= 60 && out.length < 8000 && ms < 2000,
    { lines: lines.length, bytes: out.length, ms: Math.round(ms) });
  ag.close();
}

// ---- 3. Crowded near horizon (> LOOK_DETAIL_CAP within 64 m) & unresolved seat ----
{
  const ag: any = new WorldAgent({ url: noWorldUrl(), name: "crowd" });
  const N = LOOK_DETAIL_CAP + 25;
  for (let i = 0; i < N; i++) addThing(ag, `close-${i}`, [1 + (i % 10), 0, 1 + Math.floor(i / 10)]);
  const outNear = ag.look();
  check("crowded near world caps detailed lines and reports exact overflow within 64m",
    outNear.includes(`…and 25 more things within ${LOOK_HORIZON_M}m`)
    && outNear.split("\n").filter((l) => l.startsWith("  - [close-")).length === LOOK_DETAIL_CAP);

  // Unresolved seat (meKnown === false) also bounds output
  ag.mounts.set(ag.name, { to: "missing-seat" });
  const outSeat = ag.look();
  check("unresolved seat on a large world caps detailed lines and notes position unknown",
    outSeat.includes("…and 25 more things (position unknown")
    && outSeat.split("\n").filter((l) => l.startsWith("  - [close-")).length === LOOK_DETAIL_CAP);
  ag.close();
}

// ---- 4. Landmark cap prevents flooding even with many giant objects ----
{
  const ag: any = new WorldAgent({ url: noWorldUrl(), name: "giants" });
  for (let i = 0; i < LOOK_DETAIL_CAP + 20; i++) {
    addThing(ag, `tower-${i}`, [0, 0, -200 - i * 2], { scale: 40, scale3: [40, 40, 40] });
  }
  const out = ag.look();
  const detailedCount = out.split("\n").filter((l) => l.startsWith("  - [tower-")).length;
  check("far landmarks are capped at LOOK_LANDMARK_CAP with remainder summarized",
    detailedCount === LOOK_LANDMARK_CAP && out.includes(`Further off (>${LOOK_HORIZON_M}m, ${LOOK_DETAIL_CAP + 20 - LOOK_LANDMARK_CAP} things`),
    { detailedCount });
  ag.close();
}

S.done();
