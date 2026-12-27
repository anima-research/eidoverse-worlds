// test/shared/schema-layers-test.ts — ONE description, derived readers (review 10-14 §3.4 "component description ×4"; R: fix).
//
// The registry (shared/protocol/component-spec.js) is the one place a component's fields are described: type, default,
// limits (ranges), unit (units) and one-line doc (docs). Everything else READS it:
//   shared/descriptors.js   which fields a card shows and with what widget; limits/units/docs come from the registry
//   shared/components.js             the records' params, derived through the descriptors; only alias spellings and READS by hand
//   shared/edit-schema.js             the inspector's rows (hand cards included) read limits through limitsOf
//   shared/world-entity.js            @world's terrain and grass rows likewise
//   the agent                        `schema {component}` returns the registry itself (authority.js), so its docs are these
// Before this (10-14) a field's range lived in up to three of them and drifted: the Light card's floor was 1 m where the door
// takes > 0, the records' Collider offered two shapes where the registry takes three.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/shared/schema-layers-test.ts
// Mutation that MUST go red: comment out `width: "number"` in componentspec's picture.fields → the Picture descriptor
// throws at import ("Picture.width is not a field of picture"), which this suite reports as a failure of its first check.
// Mutation that MUST go red: write `min: 1` into the Light descriptor's range ui → "Light.range states min here".
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COMPONENTS, materialize, pinOf, pinBreakList, pinVerdict, refsOf, mapRefs } from "../../shared/protocol/component-spec.js";
import { VERBSPEC, validate, verbHelp, isEphemeralVerb } from "../../shared/protocol/verb-spec.js";
import { BUILD_VERBS, request } from "../../shared/protocol/authority.js";
import { scratchWorld } from "../harness/scratch-world.ts";
import { suite } from "../gate/suite.ts";

const S = suite("schema-layers");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);
const j = (x: any) => JSON.stringify(x);
const ROOT = join(import.meta.dir, "..", "..");
const src = (p: string) => readFileSync(join(ROOT, p), "utf8");

// 1. the derived layers load (a registry field a reader names that isn't there throws at import)
let D: any = null, C: any = null, E: any = null, W: any = null, loadErr = "";
try { D = await import("../../shared/descriptors.js"); C = await import("../../shared/components.js"); E = await import("../../shared/edit-schema.js"); W = await import("../../shared/world-entity.js"); }
catch (e: any) { loadErr = String(e?.message ?? e); }
check("the derived layers (descriptors, components, editschema, worldentity) load against the registry", !!D && !!C && !!E && !!W, loadErr);
if (!D || !C || !E || !W) { console.log(`\n${S.pass} passed, ${S.fail} failed`); process.exit(1); }
const { DESCRIPTORS } = D; const { RECORDS } = C; const { inspectSchema, fieldAt, limitsOf } = E;

// the registry's limits as a row carries them: min (or gt), max; units as strings (a per-type unit picked by the card)
const regLimits = (key: string, path: string) => { const r = COMPONENTS[key]?.ranges?.[path]; if (!r || r.maxLen !== undefined || r.maxItems !== undefined) return {}; return { ...(r.min !== undefined ? { min: r.min } : r.gt !== undefined ? { min: r.gt } : {}), ...(r.max !== undefined ? { max: r.max } : {}) }; };
const regUnit = (key: string, path: string, type?: string) => { const u = COMPONENTS[key]?.units?.[path]; return u == null ? undefined : typeof u === "string" ? u : u[type ?? ""]; };

// 2. every descriptor field is a registry field (or a default the registry writes), and its limits/unit/doc are the registry's
{
  const bad: string[] = [];
  for (const [card, d] of Object.entries<any>(DESCRIPTORS)) {
    const def = COMPONENTS[d.key]; if (!def) { bad.push(`${card}: key ${d.key} unregistered`); continue; }
    for (const f of d.fields) {
      if (f.path == null) continue;
      if (!(f.path in (def.fields ?? {})) && !(!def.fields && f.path in (def.defaults ?? {})) && d.key !== "pivot") bad.push(`${card}.${f.path}: not a registry field`);
      const lim = regLimits(d.key, f.path);
      if (f.ui) { for (const k of ["min", "max"]) if (j(f.ui[k]) !== j((lim as any)[k])) bad.push(`${card}.${f.path}: row ${k} ${j(f.ui[k])} vs registry ${j((lim as any)[k])}`);
        const u = regUnit(d.key, f.path, d.type); if (!f.ui.deg && j(f.ui.unit) !== j(u)) bad.push(`${card}.${f.path}: row unit ${j(f.ui.unit)} vs registry ${j(u)}`); }
      if (j(f.doc) !== j(def.docs?.[f.path])) bad.push(`${card}.${f.path}: doc differs from the registry's`);
    }
  }
  check(`every descriptor field is a registry field, with the registry's limits, unit and doc (${Object.keys(DESCRIPTORS).length} cards)`, !bad.length, bad.slice(0, 8).join(" | "));
}

// 3. every record param that is a registry field carries the registry's default, limits, unit, doc and enum
{
  const bad: string[] = [];
  for (const [card, d] of Object.entries<any>(DESCRIPTORS)) {
    const rec = RECORDS[card]; if (!rec) { bad.push(`${card}: no record`); continue; }
    for (const f of d.fields) {
      if (f.path == null) continue;
      const p = rec.params[f.param]; if (!p) { bad.push(`${card}.${f.param}: the descriptor shows it, the record has no param`); continue; }
      const lim = regLimits(d.key, f.path);
      for (const k of ["min", "max"]) if (j(p[k]) !== j((lim as any)[k])) bad.push(`${card}.${f.param}: record ${k} ${j(p[k])} vs registry ${j((lim as any)[k])}`);
      const u = regUnit(d.key, f.path, d.type); if (j(p.unit) !== j(u)) bad.push(`${card}.${f.param}: record unit ${j(p.unit)} vs registry ${j(u)}`);
      if (j(p.hint) !== j(COMPONENTS[d.key].docs?.[f.path])) bad.push(`${card}.${f.param}: record hint differs from the registry's doc`);
      const want = D.editorDefault(card, f.k); if (want !== undefined && j(p.default) !== j(want)) bad.push(`${card}.${f.param}: record default ${j(p.default)} vs registry ${j(want)}`);
      const en = COMPONENTS[d.key].enums?.[f.path]; if (en && j(p.options) !== j(en)) bad.push(`${card}.${f.param}: record options ${j(p.options)} vs registry enum ${j(en)}`);
    }
  }
  check("every record param of a registry field is the registry's: default, limits, unit, doc, enum", !bad.length, bad.slice(0, 8).join(" | "));
  // a world record's params read the world component's types and limits
  const wbad: string[] = [];
  for (const [rec, key] of [["Terrain", "terrain"], ["Grass", "grass"], ["Sky", "sky"], ["Weather", "sky"]] as const)
    for (const [name, p] of Object.entries<any>(RECORDS[rec].params)) { const lim = regLimits(key, name); for (const k of ["min", "max"]) if (j(p[k]) !== j((lim as any)[k])) wbad.push(`${rec}.${name}: ${k} ${j(p[k])} vs ${j((lim as any)[k])}`); if (j(p.unit) !== j(regUnit(key, name))) wbad.push(`${rec}.${name}: unit`); }
  check("the world records (Sky, Weather, Terrain, Grass) carry the registry's limits and units", !wbad.length, wbad.join(" | "));
}

// 4. the inspector: one thing with every engine card; every value row a card claims is a registry field (or the card's own
//    derived row), and every numeric row of a ranged field carries the registry's limits and unit
{
  const M = (k: string, x: any = {}) => materialize(k, x).value;
  const every: any = { model: "store/x.glb", pos: [0, 0, 0], yaw: 0, light: { ...M("light"), day: false, important: true }, collider: { shape: "box" }, pivot: { pos: [0, 1, 0] },
    motion: { type: "pendulum", amp: 0.2 }, "motion:a": { type: "spin" }, "motion:b": { type: "orbit" }, "motion:c": { type: "oscillate" }, "motion:d": { type: "path", points: [[0, 0, 0], [1, 1, 1]], duration: 2 },
    openable: { open: true, angle: 1, slide: [1, 0, 0] }, grabbable: { fits: ["key"] }, particles: { effect: "fire" }, picture: { src: "store/a.png" }, sound: { src: "store/a.mp3" }, story: { title: "t", text: "x" },
    text: { text: "hi", background: 0x202020 }, "look-at": { target: "@viewer" }, physics: { kind: "dynamic", mass: 2 }, home: { pos: [0, 0, 0] } };
  const s = inspectSchema(every, "every", { parts: ["lid"], box: [[-1, 0, -1], [1, 2, 1]], materials: [], effects: () => null });
  const CARD_KEY: Record<string, string> = Object.fromEntries(Object.values<any>(DESCRIPTORS).map((d) => [d.card, d.key]));
  const bad: string[] = [];
  for (const sec of s.sections.list) {
    const card = sec.type === "LookAt" ? "LookAt" : sec.type; const d = DESCRIPTORS[card]; if (!d || card === "Transform" || card === "Sockets") continue;   // the two hand cards whose rows aren't claims: a pose's channels, a slot's rows
    const def = COMPONENTS[d.key];
    for (const a of sec.fields) {
      const f: any = fieldAt(s, a); if (!f || ["btn", "info", "json"].includes(f.t)) continue;
      const claim = D.claimOf(card, f.k); if (!claim) { bad.push(`${a}: a value row no descriptor claims`); continue; }
      if (claim.extra) continue;   // the card's own derived row (openable.by, text.plate, mesh size.x…)
      if (!(claim.path in (def.fields ?? {})) && !(!def.fields && claim.path in (def.defaults ?? {})) && d.key !== "pivot") bad.push(`${a}: claims ${claim.path}, not a field of ${d.key}`);
      if (f.t === "num") { const lim = regLimits(d.key, claim.path); for (const k of ["min", "max"]) if (j(f[k]) !== j((lim as any)[k])) bad.push(`${a}: row ${k} ${j(f[k])} vs registry ${j((lim as any)[k])}`);
        const u = regUnit(d.key, claim.path, d.type); if (!f.deg && j(f.unit) !== j(u)) bad.push(`${a}: row unit ${j(f.unit)} vs registry ${j(u)}`); }
    }
  }
  check(`the inspector's card rows ⊆ the registry's fields, with its limits and units (${s.sections.list.length} cards on one thing)`, !bad.length, bad.slice(0, 8).join(" | "));
  // the hand cards' own channel rows read the registry too: a mesh's size, an openable's slide, particles' scale, physics' numbers
  const mesh = inspectSchema({ pos: [0, 0, 0], yaw: 0, mesh: { shape: "box", size: [1, 2, 1] } }, "m");
  const rows: [any, string, string][] = [[fieldAt(mesh, "mesh.size.x"), "mesh", "size"], [fieldAt(s, "openable.slide|0"), "openable", "slide"], [fieldAt(s, "particles.scale"), "particles", "scale"]];
  const rbad = rows.filter(([f, k, p]) => !f || j({ min: f.min, max: f.max, unit: f.unit }) !== j({ ...regLimits(k, p), unit: regUnit(k, p) })).map(([, k, p]) => `${k}.${p}`);
  check("the hand cards' channel rows (mesh.size, openable.slide, particles.scale) carry the registry's limits and unit", !rbad.length, rbad.join(", "));
  // the expectations are the registry's own numbers, never restated here (a copy goes stale when the registry moves)
  const lr = COMPONENTS.light.ranges.range, sr = COMPONENTS.sound.ranges.radius;
  check("limitsOf reads gt as the floor (editschema refuses the bound itself) and skips text caps",
    lr.gt !== undefined && lr.min === undefined && j(limitsOf("light", "range")) === j({ min: lr.gt, unit: COMPONENTS.light.units.range }) && COMPONENTS.story.ranges.title.maxLen !== undefined && j(limitsOf("story", "title")) === "{}"
    && sr.min !== undefined && sr.max !== undefined && j(limitsOf("sound", "radius")) === j({ min: sr.min, max: sr.max, unit: COMPONENTS.sound.units.radius }) && E.editOps({ light: { kind: "point" } }, "l", { "light.range": String(lr.gt) }).errors.length === 1,
    j({ range: limitsOf("light", "range"), title: limitsOf("story", "title"), radius: limitsOf("sound", "radius") }));
  // the Light card's sliders: floors are the registry's, the card's own number is only the slider's span (one description, tel0s 11-06)
  { const lg = inspectSchema({ light: { kind: "point", intensity: 20, range: 10 } }, "lamp").groups?.find((g: any) => g.group === "light")?.fields ?? [];
    const row = (k: string) => lg.find((f: any) => f.k === k); const bad = ["intensity", "range"].filter((k) => !row(k) || j(row(k).min) !== j(limitsOf("light", k).min));
    check("the Light card's brightness and range sliders take their floors from the registry", lg.length > 0 && !bad.length, j(["intensity", "range"].map((k) => [k, row(k)?.min, limitsOf("light", k).min]))); }
  // physics as text rows: a refusal reads the registry's range words
  const r = E.editOps(every, "every", { "physics.mass": "2000000" });
  check("a physics number past the registry's range is refused in the registry's words", r.errors.length === 1 && /> 0 and ≤ 1000000/.test(r.errors[0]), j(r.errors));
}

// 5. @world: the terrain and grass rows carry the registry's limits and units
{
  const st = { sky: { hours: 12 }, terrain: { seed: 7, size: 160, segments: 200, amplitude: 1, flatRadius: 16 }, grass: { species: "grass", density: 1, height: 0.3, width: 40, depth: 40 } };
  const ws = W.worldSchema(st);
  const bad: string[] = [];
  for (const [g, key] of [["terrain", "terrain"], ["grass", "grass"]] as const) for (const f of ws.groups.find((x: any) => x.group === g).fields) {
    if (f.t !== "num") continue; const lim = regLimits(key, f.k); for (const k of ["min", "max"]) if (j(f[k]) !== j((lim as any)[k])) bad.push(`${g}.${f.k}: ${k} ${j(f[k])} vs ${j((lim as any)[k])}`); if (j(f.unit) !== j(regUnit(key, f.k))) bad.push(`${g}.${f.k}: unit ${j(f.unit)}`);
  }
  check("@world's terrain and grass rows carry the registry's limits and units", !bad.length, bad.join(" | "));
}

// 6. no file but the registry declares a field's limits or unit, save the editor literals one-binding-test.ts exempts
//    (editschema's Transform channels, look limits, material and light sliders): test/client/one-binding-test.ts's scan

// 7. the agent's schema is the registry: every registered component with a card has docs for every field its card shows
{
  const bad: string[] = [];
  for (const d of Object.values<any>(DESCRIPTORS)) for (const f of d.fields) if (f.path != null && !COMPONENTS[d.key].docs?.[f.path] && d.key !== "pivot" && d.key !== "transform") bad.push(`${d.key}.${f.path}`);
  check("every field a card shows has a one-line doc in the registry (what `schema` tells an agent)", !bad.length, bad.join(", "));
}

// 8. the inspector shows a registered component's status (shape audit 10-16): every card of a registered name carries it
{ const s = inspectSchema({ light: { kind: "point" }, label: "lamp" }, "lamp");
  const light = s.sections.list.find((x: any) => x.type === "Light");
  check("the inspector's Light card carries the registry's status (trial)", light?.status === "trial", j(light && { type: light.type, key: light.key, status: light.status }));
  check("the inspector says what trial means (edit/panels.js shows sec.status in the card's hint)", /sec\.status/.test(src("client/lib/edit/panels.js"))); }

// 9. C-1: looks/play metadata + perceived parity + ephemeral: true verb support
{
  const pin = JSON.parse(readFileSync(join(ROOT, "spec/registry-pin.json"), "utf8"));
  const badShape: string[] = [];
  const badField: string[] = [];
  const perceivedDrift: string[] = [];
  for (const [name, d] of Object.entries<any>(COMPONENTS)) {
    for (const k of ["looks", "play"]) {
      if (d[k] !== undefined && d[k] !== true && !(Array.isArray(d[k]) && d[k].length > 0 && d[k].every((s: any) => typeof s === "string"))) {
        badShape.push(`${name}.${k}`);
      } else if (Array.isArray(d[k])) {
        for (const s of d[k]) {
          const root = s.split(".")[0];
          if (!Object.hasOwn(d.fields ?? {}, root)) badField.push(`${name}.${k}:${s}`);
        }
      }
    }
    if (pin[name] && pin[name].perceived !== (d.perceived === true)) {
      perceivedDrift.push(`${name}: pin=${pin[name].perceived} now=${d.perceived === true}`);
    }
  }
  const spotsOk =
    Array.isArray(COMPONENTS.light.looks) && COMPONENTS.light.looks.includes("intensity") &&
    Array.isArray(COMPONENTS.light.play) && COMPONENTS.light.play.includes("intensity") &&
    COMPONENTS.disabled.play === true &&
    Array.isArray(COMPONENTS.openable.play) && COMPONENTS.openable.play.includes("open") &&
    COMPONENTS.transform.looks === undefined && COMPONENTS.transform.play === undefined &&
    COMPONENTS.places.perceived === true && COMPONENTS.clickthrough.perceived === true &&
    COMPONENTS.roles.perceived === true && COMPONENTS.capacity.perceived === true &&
    COMPONENTS.collider.perceived !== true && COMPONENTS.hidden.perceived !== true;

  const V = "c1-test-ephemeral";
  (VERBSPEC as any)[V] = { ephemeral: true, doc: "test ephemeral verb", args: { id: { type: "id", doc: "target" }, flag: { type: "bool", doc: "toggle" } }, required: ["id"] };
  let ephemeralOk = false;
  let ephDetail: any = {};
  try {
    const vGood = validate(V, { id: "a", flag: true });
    const vMiss = validate(V, {});
    const vBad = validate(V, { id: "a", flag: "nope" });
    const help = verbHelp(V);
    const notBuild = !BUILD_VERBS.has(V) && isEphemeralVerb(V) && !isEphemeralVerb("set");

    const sw = scratchWorld("sl1-eph");
    const ww = sw.world();
    const countOf = () => ww.refusedAt?.get("bob")?.length ?? 0;
    const beforeEph = countOf();
    const rEph = request(ww, "bob", V, {});
    const afterEph = countOf();
    const rNorm = request(ww, "bob", "c1-test-normal", {});
    const afterNorm = countOf();

    ephemeralOk =
      vGood === null &&
      vMiss?.code === "missing-arg" &&
      vBad?.code === "shape" &&
      help?.ephemeral === true && help?.verb === V &&
      notBuild &&
      !rEph.ok && afterEph === beforeEph &&
      !rNorm.ok && afterNorm === afterEph + 1;
    ephDetail = { vGood, vMiss: vMiss?.code, vBad: vBad?.code, helpEph: help?.ephemeral, notBuild, beforeEph, afterEph, afterNorm };
  } finally {
    delete (VERBSPEC as any)[V];
  }

  check(
    "SL1 looks/play shapes (every entry names a real field), perceived parity, and ephemeral: true verbs (validate/verbHelp/BUILD_VERBS/countRefused)",
    !badShape.length && !badField.length && !perceivedDrift.length && spotsOk && ephemeralOk,
    j({ badShape, badField, perceivedDrift, spotsOk, ephDetail }),
  );
}

// 10. C-1: pinOf() / pinBreakList() widening vs narrowing looks/play
{
  const base = pinOf();
  const widened = pinOf();
  widened.light.looks = [...widened.light.looks, "extraField"];
  widened.transform.play = ["pos"];
  widened.openable.play = true;
  const wideBreaks = pinBreakList(base, widened);
  const wideVerdict = pinVerdict(base, widened, null);

  const narrowed = pinOf();
  narrowed.light.looks = narrowed.light.looks.filter((f: string) => f !== "intensity");
  delete narrowed.openable.play;
  narrowed.disabled.play = ["value"];
  const narrowBreaks = pinBreakList(base, narrowed);
  const narrowBare = pinVerdict(base, narrowed, null);
  const narrowAcked = pinVerdict(base, narrowed, "test narrowing", "2026-12-27");

  check(
    "SL2 pinOf/pinBreakList allow widening looks/play without --ack and flag removing/narrowing as a break",
    wideBreaks.length === 0 && wideVerdict.ok &&
      narrowBreaks.length === 3 &&
      narrowBreaks.some((b: any) => /light\.looks: "intensity" is no longer allowed/.test(b.text)) &&
      narrowBreaks.some((b: any) => /openable: play is gone/.test(b.text)) &&
      narrowBreaks.some((b: any) => /disabled: play narrowed from true/.test(b.text)) &&
      !narrowBare.ok && narrowAcked.ok,
    j({ wideBreaks, narrowBreaks: narrowBreaks.map((b: any) => b.text), narrowBareOk: narrowBare.ok, narrowAckedOk: narrowAcked.ok }),
  );
}

// 11. C-1: prefixed/suffixed refsOf & mapRefs, string TargetSpec, $placeholder batch rewrite, untouched non-things
{
  const rebind = (id: string) => ({ c1: "c2", s1: "s2", z1: "z2", p1: "p2", $desk: "desk-minted" }[id] ?? id);

  const picRefs = refsOf("picture", { src: "camera:c1" });
  const picMapped = mapRefs("picture", { src: "camera:c1" }, rebind);
  const picAsset = refsOf("picture", { src: "store/images/cat.png" });
  const picUrl = refsOf("picture", { src: "https://example.com/a.png" });

  const sndRefs = refsOf("sound", { src: "mic:s1" });
  const sndMapped = mapRefs("sound", { src: "mic:s1" }, rebind);
  const sndDropped = mapRefs("sound", { src: "mic:s1" }, () => null);

  const insideRefs = refsOf("look-at", { target: "inside:z1" });
  const insideMapped = mapRefs("look-at", { target: "inside:z1" }, rebind);

  const placeRefs = refsOf("look-at", { target: "p1/north" });
  const placeMapped = mapRefs("look-at", { target: "p1/north" }, rebind);

  const phRefs = refsOf("look-at", { target: "$desk" });
  const phMapped = mapRefs("look-at", { target: "$desk" }, rebind);
  const phPrefixed = mapRefs("picture", { src: "camera:$desk" }, rebind);
  const phSuffixed = mapRefs("look-at", { target: "$desk/north" }, rebind);

  const personObj = { target: { person: "it", bone: "head" } };
  const atWord = { target: "@nearest" };
  const personId = { target: "u-abcdefg234567abcdefg" };
  const touched: string[] = [];
  const spy = (id: string) => { touched.push(id); return "WRONG"; };
  const pObjOut = mapRefs("look-at", personObj, spy);
  const atOut = mapRefs("look-at", atWord, spy);
  const pidOut = mapRefs("look-at", personId, spy);

  const homeSlashRefs = refsOf("home", { parent: { to: "lamp/top" } });

  const sw = scratchWorld("sl3-batch");
  const batchRes = sw.call("batch", {
    requests: [
      { verb: "create", args: { id: "$desk", model: "crate" } },
      { verb: "create", args: { id: "$lamp", model: "crate", components: { "look-at": { target: "$desk" }, story: { title: "note", text: "hi", marks: ["$desk"] } } } },
    ],
  });
  const deskId = batchRes.ids?.["$desk"];
  const lampId = batchRes.ids?.["$lamp"];
  const lampC = lampId ? sw.state().entities[lampId]?.c : null;
  // Prefixed/suffixed placeholder inside batch: proves placeholders() runs mapRefs (without it, '$desk/north' stays literal '$desk/north')
  const suffixedBatch = sw.call("batch", {
    requests: [
      { verb: "create", args: { id: "$desk", model: "crate" } },
      { verb: "create", args: { id: "$lamp", model: "crate", components: { "look-at": { target: "$desk/north" } } } },
    ],
  });
  const suffixedRewrote = !suffixedBatch.ok && /'[a-z2-7]{26}\/north'/.test(suffixedBatch.refused?.reason ?? "");

  check(
    "SL3 refsOf/mapRefs strip & re-wrap opted-in prefixed/suffixed refs (never plain ref), rewrite $desk/north in batch, leave non-things untouched",
    picRefs.length === 1 && picRefs[0].id === "c1" && picMapped.value?.src === "camera:c2" &&
      picAsset.length === 0 && picUrl.length === 0 &&
      sndRefs.length === 1 && sndRefs[0].id === "s1" && sndMapped.value?.src === "mic:s2" &&
      sndDropped.value === undefined && sndDropped.dropped.includes("sound.src") &&
      insideRefs.length === 1 && insideRefs[0].id === "z1" && insideMapped.value?.target === "inside:z2" &&
      placeRefs.length === 1 && placeRefs[0].id === "p1" && placeMapped.value?.target === "p2/north" &&
      homeSlashRefs.length === 1 && homeSlashRefs[0].id === "lamp/top" &&
      phRefs.length === 1 && phRefs[0].id === "$desk" && phMapped.value?.target === "desk-minted" &&
      phPrefixed.value?.src === "camera:desk-minted" && phSuffixed.value?.target === "desk-minted/north" &&
      touched.length === 0 &&
      j(pObjOut.value) === j(personObj) &&
      atOut.value?.target === "@nearest" &&
      pidOut.value?.target === "u-abcdefg234567abcdefg" &&
      batchRes.ok && !!deskId && !!lampId &&
      lampC?.["look-at"]?.target === deskId &&
      j(lampC?.story?.marks) === j([deskId]) &&
      suffixedRewrote,
    j({
      picRefs, picMapped: picMapped.value, picAsset, picUrl,
      sndRefs, sndMapped: sndMapped.value, sndDropped,
      insideMapped: insideMapped.value, placeMapped: placeMapped.value, homeSlashRefs, phMapped: phMapped.value,
      touched, batchOk: batchRes.ok, batchRefused: batchRes.refused, deskId, lampLookAt: lampC?.["look-at"], lampStory: lampC?.story,
      suffixedRewrote, suffixedReason: suffixedBatch.refused?.reason,
    }),
  );
}

S.done();
