// gate: lane=core
// test/shared/pre-pin-shapes-test.ts — C-1a-1: 0-actorId blueprints, reserved selector role IDs,
//   0.001 m thin meshes, recipe field on mesh/structure/grass, and sky.weatherIntensity rename.
//   usage: bun test/shared/pre-pin-shapes-test.ts
import { suite } from "../gate/suite.ts";
import { openLive } from "../../server/live-host.ts";
import { request } from "../../shared/protocol/authority.js";
import { isRoleId, RESERVED_IDS } from "../../shared/protocol/roles.js";
import { effectiveSky } from "../../shared/forecast.js";
import { withoutDropped } from "../../shared/protocol/component-spec.js";
import { skyReissue } from "../../shared/world-entity.js";
import { scratch } from "../gate/common.ts";

const S = suite("pre-pin-shapes");
const dir = scratch("pre-pin-shapes");
const w = openLive(dir, "pre-pin-world");
const r0 = request(w, "u-alice", "create-world", { title: "Pre-Pin Shapes" });
if (!r0.ok) throw new Error(`create-world failed: ${JSON.stringify(r0)}`);

// Row 1: blueprints.js writes zero `by` / actorId fields into hashed blueprint blobs (single & group),
// and an existing legacy blob carrying `by` still opens and updates cleanly with zero conflicts
{
  const c1 = request(w, "u-alice", "create", { components: { label: "box-a", mesh: { shape: "box", size: [1, 1, 1] } } });
  const c2 = request(w, "u-alice", "create", { components: { label: "box-b", mesh: { shape: "box", size: [1, 1, 1] } } });
  const id1 = c1.refs?.[0]?.id, id2 = c2.refs?.[0]?.id;
  const p1 = request(w, "u-alice", "publish", { from: id1, name: "single" });
  const p2 = request(w, "u-alice", "publish", { from: [id1, id2], name: "pair" });
  const h1 = p1.notes?.find((n: any) => n.record)?.record;
  const h2 = p2.notes?.find((n: any) => n.record)?.record;
  const b1 = h1 ? w.getBlob(h1) : null;
  const b2 = h2 ? w.getBlob(h2) : null;
  const noBy = !!b1 && !!b2 && !("by" in b1) && !("by" in b2) && !JSON.stringify(b1).includes("u-alice") && !JSON.stringify(b2).includes("u-alice");

  // Legacy blob with `by`: still readable by its old hash, and updating a copy to the new by-less hash has zero conflicts
  const legacyHash = w.putBlob({ ...b1, by: "u-legacy" });
  const rReg = request(w, "u-alice", "set", { id: "@world", component: `blueprints:${legacyHash.replace(/^sha256:/, "")}`, value: { name: "single", parts: 1 } });
  const copy = request(w, "u-alice", "create", { from: legacyHash });
  const copyId = copy.refs?.[0]?.id;
  const upd = copy.ok ? request(w, "u-alice", "update", { copy: copyId, to: h1 }) : { ok: false };

  S.check("blueprints omit `by`/actorId from hashed blobs, while legacy `by` blobs stay readable and update with zero conflicts",
    p1.ok && p2.ok && noBy && rReg.ok && copy.ok && upd.ok,
    JSON.stringify({ p1Ok: p1.ok, p2Ok: p2.ok, noBy, rRegOk: rReg.ok, copyOk: copy.ok, upd }));
}

// Row 2: the 8 selector keywords are reserved in roles.js and refused as custom role IDs
{
  const keywords = ["team", "self", "everyone", "nobody", "rules", "holder", "wearer", "occupant"];
  const allReserved = keywords.every((k) => RESERVED_IDS.has(k) && !isRoleId(k));
  const customOk = isRoleId("steward") && isRoleId("guide-1");
  S.check("roles.js reserves all 8 selector keywords and refuses them as custom role IDs",
    allReserved && customOk,
    JSON.stringify({ bad: keywords.filter((k) => !RESERVED_IDS.has(k) || isRoleId(k)), customOk }));
}

// Row 3: mesh accepts 0.001 m thin sizes & recipe === 1 (refuses 0 and 2); sky writes weatherIntensity, carries legacy weatherK across skyReissue/withoutDropped
{
  const thin = request(w, "u-alice", "create", { components: { label: "card", mesh: { shape: "box", size: [0.06, 0.001, 0.09], recipe: 1 } } });
  const badRecipe0 = request(w, "u-alice", "create", { components: { label: "bad0", mesh: { shape: "box", size: [1, 1, 1], recipe: 0 } } });
  const badRecipe2 = request(w, "u-alice", "create", { components: { label: "bad2", mesh: { shape: "box", size: [1, 1, 1], recipe: 2 } } });
  const grassOk = request(w, "u-alice", "set", { id: "@world", component: "grass", value: { species: "grass", size: 12, recipe: 1 } });
  const skyNew = request(w, "u-alice", "weather", { weather: "rain", weatherIntensity: 0.6 });
  const skyOld = request(w, "u-alice", "weather", { weather: "rain", weatherK: 0.6 });
  const effNew = effectiveSky(w.state().entities["@world"]?.c?.sky, Date.now());
  const legacySky = { hours: 12, weather: "storm", weatherK: 0.45 };
  const effLegacy = effectiveSky(legacySky, Date.now());
  const carried = withoutDropped("sky", legacySky);
  const reissued = skyReissue(legacySky, { hours: 18 });

  S.check("mesh allows 0.001 m thin sizes and recipe === 1 (refuses 0 and 2); sky writes weatherIntensity, refuses weatherK, and carries legacy weatherK across skyReissue/withoutDropped",
    thin.ok && !badRecipe0.ok && badRecipe0.refused?.code === "bounds" && !badRecipe2.ok && badRecipe2.refused?.code === "bounds" && grassOk.ok
      && skyNew.ok && !skyOld.ok && skyOld.refused?.code === "unknown-arg"
      && effNew.k === 0.6 && effLegacy.k === 0.45
      && carried.weatherIntensity === 0.45 && !("weatherK" in carried)
      && reissued.weatherIntensity === 0.45 && reissued.hours === 18 && !("weatherK" in reissued),
    JSON.stringify({ thin: thin.ok, badRecipe0: badRecipe0.refused?.code, badRecipe2: badRecipe2.refused?.code, grassOk: grassOk.ok, skyNew: skyNew.ok, skyOld: skyOld.refused?.code, effNew: effNew.k, effLegacy: effLegacy.k, carried, reissued }));
}

S.done();
