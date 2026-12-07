// bun test/server/avatar-perf-test.ts — the avatar loupe rank's server half: POST /thumb?perf=&v= (metadata only, no
// picture) validates the client-written numbers, RECOMPUTES the rank (a client-sent rank is ignored), MERGES into
// thumbs/meta.json (a height stamp and a perf stamp never erase each other), and the roster (/avatars) shows the rank
// only while `v` is the body's current version (a re-export withholds it). Real route(), temp dirs.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, utimesSync, rmSync } from "node:fs";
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
{ const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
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

// 3. the client half (client/lib/avatar/avatar-thumbnail.js, catalog.js's avatar cards; happy-dom, its imports stubbed for
// client importers only): wearing a body sends ONE metadata-only POST /thumb, its numbers as loaded and the version `v` of
// its path, the key as a Bearer header (never in the URL); a confirmed version is never stamped again; a server that
// doesn't confirm (a pre-stamp server) burns nothing; a confirmed stamp tells the page (bus 'avatar-perf'), which repaints
// an open avatar section. Ported from avatar-perf-probe (12-06); the call site is named-pose's
{
const { plugin } = await import('bun'), { stubResolve } = await import('../harness/stub.ts'), { tryUntil } = await import('../gate/wait.ts');
const STAMP_STUB = (await import('node:url')).fileURLToPath(new URL('../stubs/avatar-stamp-stub.mjs', import.meta.url));
plugin({ name: 'avatar-stamp-stubs', setup(b) {
  for (const m of ['core', 'base', 'assets', 'render/loadwork', 'render/render', 'debug/perfscope', '(ui/)?ui', 'writes', 'build', 'groundpanel', 'skypanel'])
    stubResolve(b, new RegExp(`^(\\.\\.?/)+${m}\\.js$`), (a) => (/[\\/]client[\\/]/.test(a.importer) ? { path: STAMP_STUB } : undefined));
} });
const { GlobalRegistrator } = await import('@happy-dom/global-registrator');
GlobalRegistrator.register();
const stub: any = await import('../stubs/avatar-stamp-stub.mjs');
const { contributeThumbnail } = await import('../../client/lib/avatar/avatar-thumbnail.js');
const catalog: any = await import('../../client/lib/edit/catalog.js');   // its avatar section: the cards and their rank pills
catalog.initPalette();   // the World sections, made as main.js makes them
const { TIER_COLORS } = await import('../../shared/perfrank.js');

// the server: every request recorded; /thumb answers as the current server does, or (old) as a pre-stamp one
const sentC: { method: string; url: URL; auth: string | null; body: unknown }[] = [];
let preStamp = false;
(globalThis as any).fetch = async (u: string, init: any = {}) => {
  const url = new URL(u, 'http://page');
  sentC.push({ method: init.method ?? 'GET', url, auth: init.headers?.authorization ?? null, body: init.body ?? null });
  if (url.pathname === '/avatars') return { ok: true, json: async () => ROSTER_C };
  return { ok: true, json: async () => (preStamp ? { ok: true, existed: true } : { ok: true, meta: true, perf: true }) };
};
// the roster as the server answers it (server/routes.ts avatarRoster): a rank only for a body stamped at its version
const ROSTER_C = [
  { name: 'bee', path: 'eidoverse/assets/vrms/bee.vrm?v=1700', perf: { tris: 123456, draws: 55, mats: 14, alpha: 3, bones: 160, texMB: 44.2, rank: 3, rankName: 'poor', worst: 'tris', v: '1700' } },
  { name: 'wasp', path: 'eidoverse/assets/vrms/wasp.vrm?v=5', perf: null },
];
const confirmed: string[] = [];
stub.bus.on('avatar-perf', ({ name }: { name: string }) => confirmed.push(name));
const STATS = { tris: 70_000, draws: 40, mats: 12, alpha: 2, bones: 120, texMB: 30.5 };
const worn = { scene: { stats: { ...STATS, extra: 9 } } };
// the portrait half is marked done, so a wear does the stamp and no render
const wear = (name: string, path: string) => { localStorage.setItem(`ew-thumb2-${name}`, '1'); return contributeThumbnail(name, worn, 'k3y', { path }); };
const stamps = (name: string) => sentC.filter((r) => r.url.pathname === '/thumb' && r.url.searchParams.get('name') === name);

await wear('bee', 'eidoverse/assets/vrms/bee.vrm?v=1700');
const [first] = stamps('bee'), q = first?.url.searchParams;
check('S1 wearing a body sends ONE POST /thumb, metadata only, for the version it was loaded from',
  stamps('bee').length === 1 && first.method === 'POST' && first.body === null && q?.get('v') === '1700' && [...(q?.keys() ?? [])].sort().join() === 'name,perf,v', sentC.map((r) => `${r.method} ${r.url.pathname}${r.url.search}`));
check('S2 …carrying the body\'s numbers as statsOf reads them, those six and nothing else', JSON.stringify(JSON.parse(q?.get('perf') ?? 'null')) === JSON.stringify(STATS), q?.get('perf'));
check('S3 …with the page\'s key as a Bearer header, never in the URL', first?.auth === 'Bearer k3y' && !q?.has('token') && !q?.has('key'), { auth: first?.auth, query: q?.toString() });
check('S4 a confirmed stamp tells the page (avatar-perf: an open avatar section re-reads the roster)', JSON.stringify(confirmed) === '["bee"]', confirmed);
await wear('bee', 'eidoverse/assets/vrms/bee.vrm?v=1700');
check('S5 wearing it again at the same version sends no second stamp', stamps('bee').length === 1, stamps('bee').length);
await wear('bee', 'eidoverse/assets/vrms/bee.vrm?v=1800');
await wear('gnat', 'eidoverse/assets/vrms/gnat.vrm?v=1800');
check('S6 a new version is stamped again, and so is another body at that same version', stamps('bee').length === 2 && stamps('bee')[1].url.searchParams.get('v') === '1800' && stamps('gnat').length === 1,
  { bee: stamps('bee').map((r) => r.url.searchParams.get('v')), gnat: stamps('gnat').length });
preStamp = true;
await wear('wasp', 'eidoverse/assets/vrms/wasp.vrm?v=5');
await wear('wasp', 'eidoverse/assets/vrms/wasp.vrm?v=5');
check('S7 a server that doesn\'t confirm the stamp (a pre-stamp server) burns nothing: the next wear tries again, and the page hears no confirmation',
  stamps('wasp').length === 2 && !confirmed.includes('wasp'), { stamps: stamps('wasp').length, confirmed });
preStamp = false;
await wear('moth', 'eidoverse/assets/vrms/moth.vrm');
check('S8 a body loaded from a path with no version stamps nothing (there is no version to rank)', stamps('moth').length === 0, stamps('moth').length);

// the avatar cards (catalog.js paintAvatars), the section open as World › avatar opens it
const avatars = stub.sections.get('avatar');
await avatars.toggle(true);
const cards = [...avatars.body.querySelectorAll('.av-grid .card')].map((c: any) => { const pill = c.querySelector('.av-shot .opt-rank');
  return { name: c.querySelector('span')?.textContent, cardTitle: c.title, pill: pill ? { rank: pill.dataset.rank, style: pill.getAttribute('style'), title: pill.title } : null }; });
const ranked = cards.find((c) => c.name === 'bee'), plain = cards.find((c) => c.name === 'wasp');
check('C1 a body with a perf record wears the rank pill, in its tier\'s colour, inset on the portrait\'s bottom-right', ranked?.pill?.rank === '3'
  && ranked.pill.style.replace(/\s/g, '').includes(`background:${TIER_COLORS[3]}`.toLowerCase()) && /right:6px;bottom:6px/.test(ranked.pill.style.replace(/\s/g, '')), ranked);
check('C2 …its hover names the rank, what set it and the numbers; the card\'s own tooltip is just the name', /^perf: poor — set by triangles\n\s+123,456 tris · 55 draws · 14 materials · 44\.2 MB textures · 160 bones · 3 transparent$/.test(ranked?.pill?.title ?? '') && ranked?.cardTitle === 'bee', ranked);
check('C3 a body without a record: no pill, and the tooltip is just the name', !!plain && !plain.pill && plain.cardTitle === 'wasp', plain);
const rosterReads = () => sentC.filter((r) => r.url.pathname === '/avatars').length, before = rosterReads();
await wear('hornet', 'eidoverse/assets/vrms/hornet.vrm?v=9');
const repainted = await tryUntil('the open avatar section re-reads the roster', () => rosterReads() > before, { ms: 2000 });
check('C4 with the avatar section open, a confirmed stamp repaints it (it re-reads the roster)', !!repainted && confirmed.includes('hornet'), { before, after: rosterReads(), confirmed });
}
S.done();
