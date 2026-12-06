// avatar-stamp-test — the avatar loupe rank's client half (client/lib/avatar/avatar-thumbnail.js): wearing a body sends
// ONE metadata-only POST /thumb with the body's numbers as loaded and the version `v` of the path it was loaded from,
// with the page's key as a Bearer header (never in the URL); a version the server confirmed is never stamped again
// (once per version, in the page's storage); a server that doesn't confirm (a pre-stamp server) burns nothing; and a
// confirmed stamp tells the page (bus 'avatar-perf', which repaints an open avatar section: catalog.js). The server
// half is avatar-perf-test. Ported from avatar-perf-probe (12-06), which wore three real bodies in a browser and never
// finished inside 600 s under cdp-pw.
//   bun test/client/avatar-stamp-test.ts
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { suite } from '../gate/suite.ts';
import { tryUntil } from '../gate/wait.ts';

const here = (p: string) => join(dirname(fileURLToPath(import.meta.url)), p);
const S = suite('avatar-stamp');
plugin({ name: 'avatar-stamp-stubs', setup(b) {
  for (const m of ['core', 'base', 'assets', 'render/loadwork', 'render/render', 'debug/perfscope', '(ui/)?ui', 'writes', 'build', 'groundpanel', 'skypanel'])
    stubResolve(b, new RegExp(`^(\\.\\.?/)+${m}\\.js$`), () => ({ path: here('../stubs/avatar-stamp-stub.mjs') }));
} });
import { GlobalRegistrator } from '@happy-dom/global-registrator';
GlobalRegistrator.register();

const stub: any = await import('../stubs/avatar-stamp-stub.mjs');
const { contributeThumbnail } = await import('../../client/lib/avatar/avatar-thumbnail.js');
const catalog: any = await import('../../client/lib/edit/catalog.js');   // its avatar section: the cards and their rank pills
catalog.initPalette();   // the World sections, made as main.js makes them
const { TIER_COLORS } = await import('../../shared/perfrank.js');

// the server: every request recorded; /thumb answers as the current server does, or (old) as a pre-stamp one
const sent: { method: string; url: URL; auth: string | null }[] = [];
let old = false;
(globalThis as any).fetch = async (u: string, init: any = {}) => {
  const url = new URL(u, 'http://page');
  sent.push({ method: init.method ?? 'GET', url, auth: init.headers?.authorization ?? null });
  if (url.pathname === '/avatars') return { ok: true, json: async () => ROSTER };
  return { ok: true, json: async () => (old ? { ok: true, existed: true } : { ok: true, meta: true, perf: true }) };
};
// the roster as the server answers it (server/routes.ts avatarRoster): a rank only for a body stamped at its version
const ROSTER = [
  { name: 'bee', path: 'eidoverse/assets/vrms/bee.vrm?v=1700', perf: { tris: 123456, draws: 55, mats: 14, alpha: 3, bones: 160, texMB: 44.2, rank: 3, rankName: 'poor', worst: 'tris', v: '1700' } },
  { name: 'wasp', path: 'eidoverse/assets/vrms/wasp.vrm?v=5', perf: null },
];
const confirmed: string[] = [];
stub.bus.on('avatar-perf', ({ name }: { name: string }) => confirmed.push(name));
const STATS = { tris: 70_000, draws: 40, mats: 12, alpha: 2, bones: 120, texMB: 30.5 };
const body = { scene: { stats: { ...STATS, extra: 9 } } };
// the portrait half is marked done, so a wear does the stamp and no render
const wear = (name: string, path: string) => { localStorage.setItem(`ew-thumb2-${name}`, '1'); return contributeThumbnail(name, body, 'k3y', { path }); };
const stamps = (name: string) => sent.filter((r) => r.url.pathname === '/thumb' && r.url.searchParams.get('name') === name);

await wear('bee', 'eidoverse/assets/vrms/bee.vrm?v=1700');
const [first] = stamps('bee'), q = first?.url.searchParams;
S.check('S1 wearing a body sends ONE POST /thumb, metadata only, for the version it was loaded from',
  stamps('bee').length === 1 && first.method === 'POST' && q?.get('v') === '1700' && [...(q?.keys() ?? [])].sort().join() === 'name,perf,v', sent.map((r) => `${r.method} ${r.url.pathname}${r.url.search}`));
S.check('S2 …carrying the body\'s numbers as statsOf reads them, those six and nothing else', JSON.stringify(JSON.parse(q?.get('perf') ?? 'null')) === JSON.stringify(STATS), q?.get('perf'));
S.check('S3 …with the page\'s key as a Bearer header, never in the URL', first?.auth === 'Bearer k3y' && !q?.has('token') && !q?.has('key'), { auth: first?.auth, query: q?.toString() });
S.check('S4 a confirmed stamp tells the page (avatar-perf: an open avatar section re-reads the roster)', JSON.stringify(confirmed) === '["bee"]', confirmed);
await wear('bee', 'eidoverse/assets/vrms/bee.vrm?v=1700');
S.check('S5 wearing it again at the same version sends no second stamp', stamps('bee').length === 1, stamps('bee').length);
await wear('bee', 'eidoverse/assets/vrms/bee.vrm?v=1800');
S.check('S6 a new version is stamped again', stamps('bee').length === 2 && stamps('bee')[1].url.searchParams.get('v') === '1800', stamps('bee').map((r) => r.url.searchParams.get('v')));
old = true;
await wear('wasp', 'eidoverse/assets/vrms/wasp.vrm?v=5');
await wear('wasp', 'eidoverse/assets/vrms/wasp.vrm?v=5');
S.check('S7 a server that doesn\'t confirm the stamp (a pre-stamp server) burns nothing: the next wear tries again, and the page hears no confirmation',
  stamps('wasp').length === 2 && !confirmed.includes('wasp'), { stamps: stamps('wasp').length, confirmed });
old = false;
await wear('moth', 'eidoverse/assets/vrms/moth.vrm');
S.check('S8 a body loaded from a path with no version stamps nothing (there is no version to rank)', stamps('moth').length === 0, stamps('moth').length);

// the avatar cards (catalog.js paintAvatars), the section open as World › avatar opens it
const avatars = stub.sections.get('avatar');
await avatars.toggle(true);
const cards = [...avatars.body.querySelectorAll('.av-grid .card')].map((c: any) => { const pill = c.querySelector('.av-shot .opt-rank');
  return { name: c.querySelector('span')?.textContent, cardTitle: c.title, pill: pill ? { rank: pill.dataset.rank, style: pill.getAttribute('style'), title: pill.title } : null }; });
const ranked = cards.find((c) => c.name === 'bee'), plain = cards.find((c) => c.name === 'wasp');
S.check('C1 a body with a perf record wears the rank pill, in its tier\'s colour, inset on the portrait\'s bottom-right', ranked?.pill?.rank === '3'
  && ranked.pill.style.replace(/\s/g, '').includes(`background:${TIER_COLORS[3]}`.toLowerCase()) && /right:6px;bottom:6px/.test(ranked.pill.style.replace(/\s/g, '')), ranked);
S.check('C2 …its hover names the rank, what set it and the numbers; the card\'s own tooltip is just the name', /^perf: poor — set by triangles\n\s+123,456 tris · 55 draws · 14 materials · 44\.2 MB textures · 160 bones · 3 transparent$/.test(ranked?.pill?.title ?? '') && ranked?.cardTitle === 'bee', ranked);
S.check('C3 a body without a record: no pill, and the tooltip is just the name', !!plain && !plain.pill && plain.cardTitle === 'wasp', plain);
const rosterReads = () => sent.filter((r) => r.url.pathname === '/avatars').length, before = rosterReads();
await wear('hornet', 'eidoverse/assets/vrms/hornet.vrm?v=9');
const repainted = await tryUntil('the open avatar section re-reads the roster', () => rosterReads() > before, { ms: 2000 });
S.check('C4 with the avatar section open, a confirmed stamp repaints it (it re-reads the roster)', !!repainted && confirmed.includes('hornet'), { before, after: rosterReads(), confirmed });
S.done();
