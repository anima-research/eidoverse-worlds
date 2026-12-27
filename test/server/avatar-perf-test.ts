// bun test/server/avatar-perf-test.ts — the avatar loupe rank's server half: POST /thumb?perf=&v= (metadata only, no
// picture) validates the client-written numbers, RECOMPUTES the rank (a client-sent rank is ignored), MERGES into
// thumbs/meta.json (a height stamp and a perf stamp never erase each other), and the roster (/avatars) shows the rank
// only while `v` is the body's current version (a re-export withholds it). Real route(), temp dirs. The client half:
// test/client/avatar-stamp-test.ts.
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, utimesSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { suite } from "../gate/suite.ts";
const S = suite("avatar-perf");
const check = (n: string, ok: unknown, d?: unknown) => S.check(n, ok, d);
const root = mkdtempSync(join(tmpdir(), "avperf-"));
process.on("exit", () => rmSync(root, { recursive: true, force: true }));   // a throw mid-test too
Object.assign(process.env, { SKIP_OPT_SWEEP: "1", WORLDS_DIR: join(root, "worlds"), OPT_DIR: join(root, "opt"), EIDOVERSE_DIR: join(root, "lib"), JOIN_TOKEN: "t0k", KTX2_TOKTX: "" });
const vdir = join(root, "lib", "eidoverse/assets/vrms"); mkdirSync(vdir, { recursive: true });
const body = join(vdir, "bee.vrm"); writeFileSync(body, "not really a vrm");
const t0 = new Date(1_700_000_000_000); utimesSync(body, t0, t0);
const { route, avatarPerfParam, avatarRoster, thumbLimits } = await import("../../server/routes.ts");
const vNow = () => String(Math.round(Bun.file(body).lastModified));
const post = (q: Record<string, string>) => route(new Request(`http://x/thumb?${new URLSearchParams({ name: "bee", ...q })}`, { method: "POST", headers: { authorization: "Bearer t0k" } }), {} as any);
const meta = () => { try { return JSON.parse(readFileSync(join(root, "opt", "thumbs", "meta.json"), "utf8")); } catch { return {}; } };
const good = { tris: 70_000, draws: 40, mats: 12, alpha: 2, bones: 120, texMB: 30.5 };

// 1. validation (pure)
check("valid numbers → a record", !!avatarPerfParam(JSON.stringify(good), "123"));
for (const [why, raw, v] of [["NaN field", { ...good, tris: "lots" }, "1"], ["negative", { ...good, draws: -1 }, "1"], ["absurd", { ...good, tris: 1e12 }, "1"],
  ["missing field", { tris: 5 }, "1"], ["no v", good, null], ["v not digits", good, "1;drop"], ["not JSON", "{", "1"],
  // Number(null) / Number([]) / Number("") are all 0: a field must BE a number, not coerce to one (review 09-30 N4)
  ["null field", { ...good, alpha: null }, "1"], ["array field", { ...good, bones: [] }, "1"], ["empty-string field", { ...good, mats: "" }, "1"],
  ["numeric-string field", { ...good, tris: "70000" }, "1"]] as const)
  check(`rejects: ${why}`, avatarPerfParam(typeof raw === "string" ? raw : JSON.stringify(raw), v as any) === null);
const lie = avatarPerfParam(JSON.stringify({ ...good, tris: 900_000, rank: 0, rankName: "excellent" }), "1");
check("the rank is recomputed: 900k tris with a claimed 'excellent' ranks by its numbers", !!lie && lie.rank > 0 && lie.rankName !== "excellent" && lie.worst === "tris", lie);

// 2. the route: token, perf-only POST (no picture), merge with height both ways
const perfQ = `name=bee&perf=${encodeURIComponent(JSON.stringify(good))}&v=${vNow()}`;
check("no token → 401", (await route(new Request(`http://x/thumb?${perfQ}`, { method: "POST" }), {} as any)).status === 401);
check("wrong Bearer → 401", (await route(new Request(`http://x/thumb?${perfQ}`, { method: "POST", headers: { authorization: "Bearer nope" } }), {} as any)).status === 401);
// the door key never rides in a URL (access logs): the old ?token= shape is refused outright, even with the right key
const rq = await route(new Request(`http://x/thumb?${perfQ}&token=t0k`, { method: "POST" }), {} as any);
check("the key as ?token= → 400, nothing stored", rq.status === 400 && !meta().bee, [rq.status, meta()]);
const r1 = await post({ height: "1.62" });
check("a height-only POST still works as before (no picture → 415, height stored)", r1.status === 415 && meta().bee?.h === 1.62, [r1.status, meta()]);
const r2 = await post({ perf: JSON.stringify(good), v: vNow() });
const j2 = r2.status === 200 ? await r2.json() : null;
check("a perf-only POST (no picture, no portrait yet) → 200 meta, confirming the stamp", j2?.ok === true && j2.meta === true && j2.perf === true, [r2.status, j2]);
check("…merged: the height survived the perf stamp", meta().bee?.h === 1.62 && meta().bee?.perf?.tris === 70_000, meta());
await post({ height: "1.70" });
check("…and the perf survived a later height stamp", meta().bee?.h === 1.7 && meta().bee?.perf?.tris === 70_000, meta());

// 3. the roster shows it for THIS version only
const entry = () => avatarRoster().find((a) => a.name === "bee");
check("roster: the current version's rank is shown", entry()?.perf?.tris === 70_000 && typeof entry()?.perf?.rankName === "string", entry());
const t1 = new Date(1_700_000_500_000); utimesSync(body, t1, t1);   // a re-export
check("roster: after a re-export the old stamp is withheld", entry()?.perf === null, entry()?.perf);
await post({ perf: JSON.stringify({ ...good, tris: 20_000 }), v: vNow() });
check("…and a fresh stamp for the new version shows", entry()?.perf?.tris === 20_000, entry()?.perf);
// 4. the store is bounded: past THUMBS_MAX distinct names a new name is refused; a name already held still updates
{ const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0, 0, 0, 1, 0]);
  const put = (name: string, q: Record<string, string> = {}) => route(new Request(`http://x/thumb?${new URLSearchParams({ name, ...q })}`, { method: "POST", headers: { authorization: "Bearer t0k" }, body: png }), {} as any);
  const was = thumbLimits.max; thumbLimits.max = 3;   // bee holds one already
  const a = await put("t-one"), b = await put("t-two"), c = await put("t-three"), cm = await put("t-four", { height: "1.5" });
  check("T1 past THUMBS_MAX names, a new portrait is refused 507 and nothing is kept for it", a.status === 200 && b.status === 200 && c.status === 507 && cm.status === 507 && !meta()["t-three"] && !meta()["t-four"], [a.status, b.status, c.status, cm.status, Object.keys(meta())]);
  const again = await put("t-one", { force: "1", height: "1.4" });
  check("T1b ...a name already held still updates", again.status === 200 && meta()["t-one"]?.h === 1.4, [again.status, meta()["t-one"]]);
  // a name the store doesn't hold is new even when it's an Object.prototype key ("constructor"): refused at the cap too
  const proto = await put("constructor");
  check("T1c ...a new name spelled like an object's own key (constructor) is refused at the cap too", proto.status === 507, proto.status);
  // T2: two new names posted at once with one name left: both pass the check before their bodies are read, so the cap is
  // held again at the write. Each body is held open until both posts are waiting on it (a pull = the route is reading)
  const held = () => { let reached!: () => void, release!: () => void;
    const r = new Promise<void>((res) => { reached = res; }), go = new Promise<void>((res) => { release = res; });
    let sent = false;
    const body = new ReadableStream<Uint8Array>({ async pull(c) { if (sent) { c.close(); return; } reached(); await go; sent = true; c.enqueue(png); } }, { highWaterMark: 0 });
    return { body, reached: r, release }; };
  const names = () => new Set([...readdirSync(join(root, "opt", "thumbs")).filter((f) => f.endsWith(".png")).map((f) => f.slice(0, -4)), ...Object.keys(meta())]);
  thumbLimits.max = names().size + 1;
  const pa = held(), pb = held();
  const post2 = (name: string, b: ReadableStream<Uint8Array>) => route(new Request(`http://x/thumb?name=${name}`, { method: "POST", headers: { authorization: "Bearer t0k" }, body: b }), {} as any);
  const ra = post2("race-a", pa.body), rb = post2("race-b", pb.body);
  await Promise.all([pa.reached, pb.reached]); pa.release(); pb.release();
  const both = [(await ra).status, (await rb).status].sort();
  check("T2 two new names posted at once with one name left under THUMBS_MAX: one is kept, the other refused 507 at the write", both[0] === 200 && both[1] === 507 && names().size === thumbLimits.max, { both, names: names().size, max: thumbLimits.max });
  thumbLimits.max = was; }

// 5. somebody signed in, with no join key, sends both: on a server where people sign in, nobody's portrait or stamp was ever kept
{ const { identitySessions } = await import("../../server/auth.ts"), sid = "a".repeat(64), png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0, 0, 0, 1, 0]);
  const signIn = (...scopes: string[]) => identitySessions.set(sid, { sub: "human:u_test", name: "tester", scopes, exp: Date.now() + 60_000 } as any);
  const kept = (name: string) => [existsSync(join(root, "opt", "thumbs", `${name}.png`)), meta()[name]?.perf?.tris ?? null];
  const send = async (name: string, site = "same-origin", picture: BodyInit = png) => { const headers = { cookie: `ew_sess=${sid}`, "sec-fetch-site": site }, at = (q: Record<string, string>) => `http://x/thumb?${new URLSearchParams({ name, ...q })}`;
    const stamp = await route(new Request(at({ perf: JSON.stringify(good), v: "1" }), { method: "POST", headers }), {} as any), portrait = await route(new Request(at({}), { method: "POST", headers, body: picture }), {} as any);
    return [stamp.status, portrait.status, ...kept(name)]; };
  const got: Record<string, unknown> = {};
  signIn("worlds:join"); got.signedIn = await send("in"); got.elsewhere = await send("other-site", "same-site");
  got.replacing = (await route(new Request("http://x/thumb?name=in&force=1", { method: "POST", headers: { cookie: `ew_sess=${sid}`, "sec-fetch-site": "same-origin" }, body: png }), {} as any)).status;
  signIn("worlds:spectate"); got.watching = await send("watching");
  signIn("worlds:join"); got.leaving = await send("leaving", "same-origin", new ReadableStream({ pull(c) { identitySessions.delete(sid); c.enqueue(png); c.close(); } }, { highWaterMark: 0 }));
  signIn("worlds:join"); const huge = png.slice(); huge.set([0, 0, 255, 255, 0, 0, 255, 255], 16); got.huge = await send("huge", "same-origin", huge);
  identitySessions.delete(sid); got.guest = await send("guest");
  check("P1 somebody signed in to join sends their portrait and stamp; a watcher, a guest and another site send neither, replacing one takes the join key, a picture still on its way at sign-out isn't kept, and neither is a small file that unpacks to 65,535 px", JSON.stringify(got) === JSON.stringify({
    signedIn: [200, 200, true, 70_000], elsewhere: [401, 401, false, null], replacing: 403, watching: [401, 401, false, null], leaving: [200, 401, false, 70_000], huge: [200, 413, false, 70_000], guest: [401, 401, false, null] }), got); }

// the client half (the stamp, the cards) is test/client/avatar-stamp-test.ts
S.done();
