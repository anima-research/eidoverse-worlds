// panels-history-test — the History panel's own reads (client/lib/edit/panels.js histLoad/histFailed), executed headless with
// every client module it imports stubbed; shared/ and the edit helpers it reads through (historyrows, backoff, latestread)
// are the shipped ones. The request is scripted, the server clock pinned, and the retry timers held and fired by hand.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/panels-history-test.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { mock } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { suite } from "../gate/suite.ts";
import { tryUntil, pause } from "../gate/wait.ts";
GlobalRegistrator.register({ width: 800, height: 600 });
const S = suite("panels-history");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

const edit = (p: string) => fileURLToPath(new URL(`../../client/lib/edit/${p}`, import.meta.url));
const REAL = new Set(["./historyrows.js", "./backoff.js", "./latestread.js", "../../../shared/thingref.js"]);
const exportsOf = (file: string) => {
  const src = readFileSync(file, "utf8"), names = new Set<string>();
  for (const m of src.matchAll(/^export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
  for (const m of src.matchAll(/^export\s*\{([^}]*)\}/gm)) for (const n of m[1].split(",")) { const k = n.trim().split(/\s+as\s+/).pop(); if (k) names.add(k); }
  return names;
};
const THREE = await import("../../client/node_modules/three/build/three.module.js");
let NOW = 1_800_000_000_000, selId: string | null = null, canBuild = true, xrOn = false, wsMode: string | null = null;
let levelOverride: Record<string, string> = {};
const asked: any[] = [];
let answer: (args: any) => Promise<any> = async () => ({ ok: true, entries: [] });
let lookAnswer: (args: any) => Promise<any> = async () => ({ ok: true, things: [] });
const drawnModels: Record<string, string> = {};
const objectNames: Record<string, string> = {};
const own: Record<string, Record<string, unknown>> = {
  "../core.js": { THREE, scene: new THREE.Scene() },
  "../base.js": { bus: { on() {}, emit() {} }, CONFIG: { params: new URLSearchParams("world=t") } },
  "../serverclock.js": { serverNow: () => NOW },
  "../world.js": { entities: new Map(), bagOf: () => null, avatarMounts: new Map(), drawnModelOf: (id: string) => drawnModels[id] ?? null, objectNameOf: (id: string) => objectNames[id] ?? id },
  "./build.js": { refreshOutline() {}, setRemoveHook() {}, holdGhost() {}, getTool: () => "move", setTool() {}, setSeePickFilter() {}, workspaceMode: () => wsMode },
  "../../../shared/hierarchy.js": { treeRows: (w: Record<string, unknown>) => Object.keys(w).filter((k) => k !== "@world").map((id) => ({ id, depth: 0 })), kindHint: () => "", ancestors: () => [] },
  "../../../shared/protocol/view.js": { compEntries: () => [], compKeys: () => [], recordComponents: () => ({}) },
  "./keyhints.js": { KEYHINTS: { duplicate: { before: "" }, toggleEnabled: { before: "" } }, withKeys: (s: string) => s },
  "../net.js": { sendRequest: (verb: string, args: any) => { asked.push({ verb, args }); return verb === "look" ? lookAnswer(args) : answer(args); }, replica: { st: { entities: {} } }, net: {}, requestDebug: async () => ({}) },
  "../ui/ui.js": { flashHint() {}, html: (s: TemplateStringsArray, ...v: unknown[]) => s.reduce((a, x, i) => a + x + (i < v.length ? String(v[i]) : ""), "") },
  "../xr/xrpanels.js": { registerXRPanel() {}, xrPanelsShown: () => xrOn },
  "./selection.js": { selection: () => (selId ? { kind: "things", ids: [selId] } : { kind: "world", ids: [] }), clear() { selId = null; }, set(ids: string[]) { selId = ids[0] ?? null; } },
  "../scenegraph.js": { sceneSelected: () => selId, sceneSelect(id: string) { selId = id; } },
  "../state.js": { state: { st: { entities: { proxy: { hidden: true, label: "Secret Wall" } } } }, onWorldChange: () => () => {} },
  "../player/controller.js": { myState: { pos: new THREE.Vector3() }, frameOn() {} },
  "../../../shared/protocol/perceive.js": { hasLevel: (l: string, m: string) => (({ none: 0, see: 1, inspect: 2, edit: 3 } as any)[l] ?? 0) >= (({ none: 0, see: 1, inspect: 2, edit: 3 } as any)[m] ?? 4) },
  "./writes.js": { hasBuildRights: () => canBuild, hasInspectRights: () => canBuild, clientLevelFor: (id: string) => levelOverride[id] ?? (canBuild ? "edit" : id === "proxy" ? "none" : "see"), mayLift: () => canBuild, unbindOps: () => [], compsOf: () => ({}), nameOf: String, blueprints: () => [] },
};
const src = readFileSync(edit("panels.js"), "utf8");
for (const m of src.matchAll(/^import\s[\s\S]*?\sfrom\s+'(\.{1,2}\/[^']+)';/gm)) {
  const spec = m[1];
  if (REAL.has(spec)) continue;
  const file = fileURLToPath(new URL(spec, new URL(`../../client/lib/edit/`, import.meta.url)));
  const stub: Record<string, unknown> = {};
  for (const n of exportsOf(file)) stub[n] = () => undefined;
  mock.module(file, () => ({ ...stub, ...(own[spec] ?? {}) }));
}
const P = await import("../../client/lib/edit/panels.js");
check("setup: panels.js loads with its client imports stubbed", typeof P._test?.historyFields === "function");

// the History panel's retry waits (backoff from 2 s) are held here and fired by hand; shorter timers (the 250 ms read pacing) run
const realSetTimeout = globalThis.setTimeout;
const held: (() => void)[] = [];
const realClearTimeout = globalThis.clearTimeout;
globalThis.setTimeout = ((fn: () => void, ms = 0, ...a: any[]) => {
  if (!(ms >= 2000 && /edit[\/\\]panels\.js/.test(new Error().stack ?? ""))) return realSetTimeout(fn, ms, ...a);
  held.push(fn); return fn;
}) as typeof setTimeout;
globalThis.clearTimeout = ((h: any) => { const i = held.indexOf(h); if (i >= 0) held.splice(i, 1); else realClearTimeout(h); }) as typeof clearTimeout;
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const fields = () => P._test.historyFields() as any[];
const says = (re: RegExp) => fields().some((f) => re.test(String(f.value ?? "")));
const reads = () => asked.filter((x) => x.verb === "history").length;
const refused = async () => ({ ok: false, refused: { reason: "the log is busy" } });
const thrown = async () => { throw new Error("socket closed"); };
const fine = async () => ({ ok: true, entries: [] });

// one failed read, then: does the panel schedule its own retry, and does that retry re-read with no other repaint (the 3 s key unchanged)?
async function failThenRetry(label: string, view: string | null, fail: () => Promise<any>) {
  selId = view; NOW += 3_000; held.length = 0; answer = fail;
  const before = reads();
  fields();
  const failed = !!(await tryUntil(`${label}: the read went out and failed`, async () => { await flush(); return reads() === before + 1 && says(/couldn't read the log/); }, { ms: 3_000 }));
  const timers = held.length;
  answer = fine;
  for (const f of held.splice(0)) f();
  fields();
  const again = !!(await tryUntil(`${label}: the retry's read`, async () => { await flush(); fields(); return reads() === before + 2 && !says(/couldn't read the log/); }, { ms: 3_000 }));
  return { failed, timers, again, reads: reads() - before };
}

{ const r = await failThenRetry("thing, refused", "crate", refused);
  check("control: a refused read of a thing's history schedules a retry, and the retry reads again", r.failed && r.timers === 1 && r.again, r); }
{ const r = await failThenRetry("world, refused", null, refused);
  check("G2-024 a refused read of the whole world's history schedules its own retry, and the retry reads again with no other repaint", r.failed && r.timers === 1 && r.again, r); }
{ const r = await failThenRetry("world, thrown", null, thrown);
  check("G2-024 a whole-world read that throws (no answer) is retried the same way", r.failed && r.timers === 1 && r.again, r); }
{ const r = await failThenRetry("thing, thrown", "crate", thrown);
  check("G2-024 a thing's history read that throws is retried too, as a refused one is", r.failed && r.timers === 1 && r.again, r); }
{ // an answer the panel can't read (the handler throws) is not a failed read: no retry, or it would ask again every 2 s
  selId = null; NOW += 3_000; held.length = 0; answer = async () => ({ ok: true, entries: null });
  const before = reads();
  fields();
  const shown = !!(await tryUntil("the unreadable answer is shown as a failure", async () => { await flush(); return reads() === before + 1 && says(/couldn't read the log/); }, { ms: 3_000 }));
  check("G2-024 an answer whose rows can't be read is shown as a failure and not retried", shown && held.length === 0, { shown, timers: held.length });
}
{ // a whole-world read that fails after a newer read began (a thing was selected and the world again) is stale: it schedules nothing
  answer = fine; selId = null; NOW += 3_000; fields(); await tryUntil("a clean world read", async () => { await flush(); return !says(/couldn't read the log/); }, { ms: 3_000 });
  held.length = 0;
  let fail!: (e: Error) => void;
  answer = () => new Promise((_, rej) => { fail = rej; });
  NOW += 3_000; const before = reads();
  fields();
  await tryUntil("the world read is in flight", async () => { await flush(); return reads() === before + 1; }, { ms: 3_000 });
  answer = fine; selId = "crate"; fields();
  await tryUntil("the thing's read went out", async () => { await flush(); return reads() === before + 2; }, { ms: 3_000 });
  selId = null; fields();
  fail(new Error("socket closed")); await flush(); await flush();
  const timers = held.length;
  const next = !!(await tryUntil("the world's own newer read", async () => { await flush(); return reads() === before + 3; }, { ms: 3_000 }));
  check("G2-024 a stale whole-world read that throws after a newer read began schedules no retry", timers === 0 && next, { timers, next, reads: reads() - before });
}
{ // #440 round 2 (bot 10): one retry timer at a time, and the 3 s key rollover doesn't read while a retry is waiting
  selId = null; NOW += 3_000; held.length = 0; answer = refused;
  const before = reads();
  fields();
  await tryUntil("the world read failed", async () => { await flush(); return (reads() === before + 1 && says(/couldn't read the log/)) || undefined; }, { ms: 3_000 });
  NOW += 3_000; fields(); await pause("past the 250 ms read pacing, so a read the rollover started would have gone out", 400); await flush(); fields();
  check("G2-024 while a retry is waiting, a repaint after the 3 s key rollover starts no read of its own",
    reads() === before + 1 && held.length === 1, { reads: reads() - before, timers: held.length });
  answer = refused; selId = "crate"; fields();
  await tryUntil("the thing's read failed", async () => { await flush(); return (reads() === before + 2 && says(/couldn't read the log/)) || undefined; }, { ms: 3_000 });
  check("G2-024 a selection change cancels the old view's retry: one timer waits, the thing's", held.length === 1, { timers: held.length });
  answer = fine; held.splice(0).forEach((f) => f()); fields();
  await tryUntil("the thing's retry read", async () => { await flush(); fields(); return !says(/couldn't read the log/) || undefined; }, { ms: 3_000 });
}
{ // #161 + #543 SHOULD 1: without build rights (including ?canvasquads VR where workspaceMode stays null),
  // build/attributes/history/console return only "needs build rights", while hierarchy/inspector lazily
  // fetch from existing server `look` (sorted flat, short #handle, never walking state.st.entities) and
  // Inspector selects its field set per thing via `levelFor`.
  canBuild = false; xrOn = true; P._test.resetSeeState();
  const gateMsg = (rows: any[]) => rows.length === 1 && /needs build rights/.test(String(rows[0]?.value ?? ""));
  check("#161/#543 without build rights, build/buildVR/attributes/history/console panels return only a rights notice",
    gateMsg(P._test.panel("build").fields()) && gateMsg(P._test.panel("build").vr.fields())
      && gateMsg(P._test.panel("attributes").fields()) && gateMsg(P._test.panel("history").fields())
      && gateMsg(P._test.panel("console").fields()));
  const longId = "zheqxe35zannoigvny53eapedq";
  let mugVisible = true;
  let mugLevel = "see";
  lookAnswer = async () => ({
    ok: true,
    things: mugVisible ? [{ id: longId, name: "Blue Mug", asset: "mimic", description: "Warm tea", level: mugLevel, actions: ["sip"], at: [7.31, 0, -4.19] }] : [],
  });
  P._test.panel("hierarchy").fields();
  const loaded = !!(await tryUntil("?canvasquads VR basic hierarchy lazily loads server look list", async () => {
    await flush();
    const t = (P._test.panel("hierarchy").fields() as any[]).find((x) => x.t === "tree");
    return t?.rows?.length === 1 && t.rows[0].id === longId;
  }, { ms: 2_000 }));
  const hFields = P._test.panel("hierarchy").fields() as any[];
  const tree = hFields.find((x) => x.t === "tree");
  const hJson = JSON.stringify(hFields);
  check("#161 read-only hierarchy (incl. ?canvasquads VR) loads flat server look list with short #handle and zero proxies or edit menus",
    loaded && tree?.rows?.[0]?.depth === 0 && tree.rows[0].noDrag === true
      && String(tree.rows[0].sub).startsWith("#") && String(tree.rows[0].sub).length < longId.length
      && !tree.rows[0].menu && !tree.rows[0].lockable && !hJson.includes("Secret Wall") && !hJson.includes("proxy"),
    hJson.slice(0, 300));
  // Filter by hidden asset must NOT match for readers without inspect
  P._test.panel("hierarchy").dispatch("filter", "mimic");
  const filteredBasic = ((P._test.panel("hierarchy").fields() as any[]).find((x) => x.t === "tree")?.rows ?? []) as any[];
  P._test.panel("hierarchy").dispatch("filter", "");
  selId = null;
  P._test.panel("hierarchy").dispatch("sel", longId);
  const selAfterClick = selId;
  P._test.panel("hierarchy").dispatch("step", 1);
  const iFields = P._test.panel("inspector").fields() as any[];
  const iJson = JSON.stringify(iFields);
  const handleBtn = iFields.find((x) => x.k === "copyid");
  check("#161 read-only hierarchy click/step selects cleanly and withholds asset/model from both filter and inspector for readers without inspect",
    selAfterClick === longId && filteredBasic.length === 0 && !!handleBtn && String(handleBtn.label).startsWith("#") && String(handleBtn.label).length < longId.length
      && iJson.includes("Blue Mug") && !iFields.some((x) => x.label === "model") && !iJson.includes("mimic") && iJson.includes("Warm tea") && iJson.includes("sip")
      && !iJson.includes("7.31") && !iJson.includes("placed by") && !iJson.includes("Transform") && !iJson.includes("matches what a basic"),
    { filteredBasic, iJson: iJson.slice(0, 350) });
  // Explicit workspaceMode === "see" stays strictly read-only even for builders/owners (e.g. phone or looking-mode Inspect),
  // and shows + filters by `asset` only when `level` grants inspect.
  canBuild = true; wsMode = "see"; mugLevel = "edit"; P._test.resetSeeState();
  P._test.panel("hierarchy").fields();
  await tryUntil("inspect-level see list reloads", async () => {
    await flush();
    const f = P._test.panel("inspector").fields() as any[];
    return f.some((x) => x.label === "model" && x.value === "mimic");
  }, { ms: 2_000 });
  P._test.panel("hierarchy").dispatch("filter", "mimic");
  const filteredInspect = ((P._test.panel("hierarchy").fields() as any[]).find((x) => x.t === "tree")?.rows ?? []) as any[];
  P._test.panel("hierarchy").dispatch("filter", "");
  const builderSeeFields = P._test.panel("inspector").fields() as any[];
  check("#161 explicit 'see' workspace mode stays strictly read-only for builders/owners and shows/filters asset only when level grants inspect",
    filteredInspect.length === 1 && builderSeeFields.some((x) => x.label === "model" && x.value === "mimic")
      && !JSON.stringify(builderSeeFields).includes("placed by") && !JSON.stringify(builderSeeFields).includes("Transform"),
    { filteredInspect, builderSeeFields: JSON.stringify(builderSeeFields) });
  wsMode = null; canBuild = false; mugLevel = "see";
  // Per-thing levelFor seam: if levelFor returns "inspect" for a specific id (future own-avatar), Inspector leaves read-only path even without global build rights
  levelOverride = { [longId]: "inspect" };
  P._test.resetSeeState();
  const ownFields = P._test.panel("inspector").fields() as any[];
  check("#161 inspector chooses field set per thing via levelFor (not global hasBuildRights)",
    !JSON.stringify(ownFields).includes("not visible"), JSON.stringify(ownFields));
  levelOverride = {};
  // Hidden proxy id is refused
  selId = "proxy";
  const pFields = P._test.panel("inspector").fields() as any[];
  check("#161 read-only inspector refuses unlisted hidden proxy id",
    pFields.every((x) => x.t === "info") && !JSON.stringify(pFields).includes("Secret Wall"),
    JSON.stringify(pFields));
  // #161 objectNameOf parity in full builder hierarchy: an unlabeled object-root whose model lives on a child part uses objectNameOf (not 'thing')
  canBuild = true; wsMode = "edit"; xrOn = false;
  (own["../state.js"].state as any).st.entities = { bench: { "object-root": {} } };
  drawnModels.bench = "furniture/oak_bench.glb";
  objectNames.bench = "Oak Bench";
  const fullHier = P._test.panel("hierarchy").fields() as any[];
  const benchRow = fullHier.find((x) => x.t === "tree")?.rows?.find((r: any) => r.id === "bench");
  check("#161 full hierarchy resolves unlabeled object-root name via objectNameOf (drawnModelOf parity)",
    benchRow?.label === "Oak Bench", JSON.stringify(benchRow));
  wsMode = null;
}
globalThis.setTimeout = realSetTimeout; globalThis.clearTimeout = realClearTimeout;
S.done();
