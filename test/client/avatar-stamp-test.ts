// avatar-stamp-test — the avatar loupe rank's client half (client/lib/avatar/avatar-thumbnail.js, catalog.js's avatar
// cards), on happy-dom and test/stubs/avatar-stamp-stub.mjs: wearing a body sends ONE metadata-only POST /thumb, once per
// version, the key in a header; a confirmed stamp repaints an open avatar section. From avatar-perf-probe (12-06); the
// server half is test/server/avatar-perf-test.ts, the call site named-pose's.
//
//   bun test/client/avatar-stamp-test.ts
import { plugin } from 'bun';
import { fileURLToPath } from 'node:url';
import { stubResolve } from '../harness/stub.ts';
import { came } from '../gate/wait.ts';
import { suite } from '../gate/suite.ts';
const S = suite('avatar-stamp');
const check = (n: string, ok: unknown, d?: unknown) => S.check(n, ok, d);
const STAMP_STUB = fileURLToPath(new URL('../stubs/avatar-stamp-stub.mjs', import.meta.url));
plugin({ name: 'avatar-stamp-stubs', setup(b) {
  for (const m of ['core', 'base', 'assets', 'render/load-work', 'render/render', 'debug/perf-scope', '(ui/)?ui', 'writes', 'build', 'ground-panel', 'sky-panel'])
    stubResolve(b, new RegExp(`^(\\.\\.?/)+${m}\\.js$`), () => ({ path: STAMP_STUB }));
} });
const { GlobalRegistrator } = await import('@happy-dom/global-registrator');
GlobalRegistrator.register();
const stub: any = await import('../stubs/avatar-stamp-stub.mjs');
const { contributeThumbnail } = await import('../../client/lib/avatar/avatar-thumbnail.js');
const catalog: any = await import('../../client/lib/edit/catalog.js');   // its avatar section: the cards and their rank pills
catalog.initPalette();   // the World sections, made as main.js makes them
const { TIER_COLORS } = await import('../../shared/perf-rank.js');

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
check('C1 a body with a perf record wears the rank pill, in its tier\'s colour', ranked?.pill?.rank === '3'
  && ranked.pill.style.replace(/\s/g, '').includes(`background:${TIER_COLORS[3]}`.toLowerCase()), ranked);
// the tris in the runtime's own locale, as catalog.js formats them (toLocaleString): a locale with another separator is no red
const tris = (123456).toLocaleString().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
check('C2 …its hover names the rank, what set it and the numbers; the card\'s own tooltip is just the name', new RegExp(`^perf: poor — set by triangles\\n\\s+${tris} tris · 55 draws · 14 materials · 44\\.2 MB textures · 160 bones · 3 transparent$`).test(ranked?.pill?.title ?? '') && ranked?.cardTitle === 'bee', ranked);
check('C3 a body without a record: no pill, and the tooltip is just the name', !!plain && !plain.pill && plain.cardTitle === 'wasp', plain);
const rosterReads = () => sentC.filter((r) => r.url.pathname === '/avatars').length, before = rosterReads();
await wear('hornet', 'eidoverse/assets/vrms/hornet.vrm?v=9');
const repainted = await came(() => rosterReads() > before, { ms: 2000 });
check('C4 with the avatar section open, a confirmed stamp repaints it (it re-reads the roster)', repainted && confirmed.includes('hornet'), { before, after: rosterReads(), confirmed });
S.done();
