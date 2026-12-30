// perfscope (client/lib/debug/perf-scope.js) — the viewer-local cost overlay, driven with REAL three against a
// small scene fixture (test/stubs/perf-scope-stub.mjs): modes on/off, solid vs overlay, hull/veil creation and
// teardown counts, the texture-bytes estimate (mip factor, bpp, compressed payloads, hidden-LOD textures),
// the receipt, the loupe's switch, and render.js's measured drawStats feed. Each block names the product
// line that must turn it red:
//   · applyTint skipping fabric when solid (perf-scope.js `if (fabric && !solidOn) continue`) → "solid tints the fabric"
//   · setMode('off') leaving overlays behind (perf-scope.js `if (mode === 'off') clearTint()`) → "off tears every overlay down"
//   · texBytes without the mip factor (perf-scope.js `(hasMips ? 4 / 3 : 1)`)                → "texture VRAM counts the mip chain"
//   · the receipt's page keeping its query (perf-scope.js `location.origin + location.pathname`) → "the receipt carries no credential"
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/perf-scope-test.ts
import { fileURLToPath } from "node:url";
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
plugin({ name: 'perfscope-stubs', setup(b) {
  for (const m of ['core', 'base', 'world']) stubResolve(b, new RegExp(`^(\\.\\.?/)+${m}\\.js$`), () => ({ path: here('../stubs/perf-scope-stub.mjs') }));
  stubResolve(b, /^(\.\.?\/)+(render\/)?load-work\.js$/, () => ({ path: here('../stubs/load-work-stub.mjs') }));
  stubResolve(b, /^(\.\.?\/)+render\/governor\.js$/, () => ({ path: here('../stubs/perf-scope-stub.mjs') }));
} });
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { suite } from "../gate/suite.ts";
GlobalRegistrator.register();

const stub = await import('../stubs/perf-scope-stub.mjs');
const { THREE, scene, entities, entityMeta, renders } = stub;
const ps = await import('../../client/lib/debug/perf-scope.js');
const prewarm = await import('../../client/lib/render/shader-prewarm.js');
const render = await import('../../client/lib/render/render.js');

const S = suite("perfscope");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);
const tick = () => new Promise((r) => setImmediate(r));

// ---- the fixture: three entities, a person, two fabric meshes, an instanced crowd, a hidden LOD
const box = () => new THREE.BoxGeometry(1, 1, 1);                       // 12 tris
const T = ps.TIERS;
// 2400×2100 RGBA8 with a mip chain: 20.16 MB flat, 26.88 MB with the ×4/3 — straddles the 24 MB tier line
const bigTex = new THREE.DataTexture(null, 2400, 2100); bigTex.generateMipmaps = true; bigTex.minFilter = THREE.LinearMipmapLinearFilter;
// 1000×1000 RGBA8, no mips (DataTexture defaults: Nearest, generateMipmaps false): exactly 4.0 MB
const flatTex = new THREE.DataTexture(null, 1000, 1000);
// 2000×2000 single-channel, no mips: 4.0 MB (1 bpp), not 16
const redTex = new THREE.DataTexture(null, 2000, 2000, THREE.RedFormat);
// a compressed texture bills its real mip payloads: 3,000,000 + 600,000 B
const ktxTex = new THREE.CompressedTexture([{ data: new Uint8Array(3_000_000), width: 2048, height: 2048 }, { data: new Uint8Array(600_000), width: 1024, height: 1024 }], 2048, 2048);

const entity = (id: string, model: string, ...meshes: any[]) => { const g = new THREE.Group(); g.name = id; g.add(...meshes); scene.add(g); entities.set(id, g); entityMeta.set(id, { kind: 'thing', model }); return g; };   // world.js metaOf's shape: {kind, model?}
const fountainMesh = new THREE.Mesh(box(), new THREE.MeshStandardMaterial({ map: bigTex }));
const fountain = entity('fountain', 'library/fountain.glb', fountainMesh);
const ktxMesh = new THREE.Mesh(box(), new THREE.MeshStandardMaterial({ map: ktxTex }));
entity('ktxthing', 'library/ktx.glb', ktxMesh);
const redMesh = new THREE.Mesh(box(), new THREE.MeshBasicMaterial({ map: redTex }));
entity('redthing', 'library/red.glb', redMesh);
// a visible low-poly level plus a HIDDEN high-poly one carrying the texture: tris bill the shown chain, VRAM bills both
const lodLow = new THREE.Mesh(box(), new THREE.MeshStandardMaterial());
const lodHigh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 24), new THREE.MeshStandardMaterial({ map: flatTex })); lodHigh.visible = false;
entity('lodthing', 'library/lod.glb', lodLow, lodHigh);
const crowdMesh = new THREE.InstancedMesh(box(), new THREE.MeshStandardMaterial(), 50);
entity('crowd', 'library/crowd.glb', crowdMesh);
const keir = new THREE.Group(); keir.userData.who = 'keir';
const keirMesh = new THREE.Mesh(box(), new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.6 }));   // see-through: never hulled
keir.add(keirMesh); scene.add(keir);
const terrain = new THREE.Mesh(new THREE.PlaneGeometry(10, 10, 4, 4), new THREE.MeshStandardMaterial()); terrain.name = 'terrain';
const sky = new THREE.Mesh(new THREE.SphereGeometry(50, 8, 6), new THREE.MeshBasicMaterial({ side: THREE.BackSide })); sky.name = 'sky';
scene.add(terrain, sky);
scene.updateMatrixWorld(true);

// ---- counting helpers: overlays are the perfscopeIgnore children perfscope hangs under the originals
type Ov = { veils: any[]; hulls: any[] };
const overlays = (root: any = scene): Ov => { const r: Ov = { veils: [], hulls: [] }; root.traverse((o: any) => { if (!o.userData?.perfscopeIgnore || !o.isMesh) return; const n = o.material?.name ?? ''; if (n.startsWith('perfscope-hull')) r.hulls.push(o); else if (/^perfscope-(tint|solid)/.test(n)) r.veils.push(o); }); return r; };
const veilOf = (mesh: any) => overlays(mesh).veils.find((v) => v.parent === mesh);
const hullOf = (mesh: any) => overlays(mesh).hulls.find((v) => v.parent === mesh);
const hex = (m: any) => '#' + m.color.getHexString();
const shownOverlayMeshes = () => { let n = 0; const visit = (o: any) => { if (!o.visible) return; if (o.isMesh && o.userData?.perfscopeIgnore) n++; for (const c of o.children) visit(c); }; visit(scene); return n; };

// statsOf: one tree's numbers, as the avatar stamp sends them (avatar-thumbnail.js; avatar-stamp-test S2 holds the wiring)
{ const shared = new THREE.MeshStandardMaterial({ map: flatTex }), glassy = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.5 });
  const body = new THREE.Group(); body.add(new THREE.Mesh(box(), shared), new THREE.Mesh(box(), shared), new THREE.Mesh(box(), glassy));
  const s = ps.statsOf(body, 'body');
  check('statsOf: 3 boxes, 2 materials (one see-through), one 4 MB texture → 36 tris, 18 draws (a box is 6 groups), 2 mats, 1 alpha, 0 bones, 4 MB',
    s.tris === 36 && s.draws === 18 && s.mats === 2 && s.alpha === 1 && s.bones === 0 && s.texMB === 4, JSON.stringify(s)); }

// ============================================================ off → tris
console.log('PERFSCOPE — modes: off, tris');
{ check('starts off, no overlays', ps.activeMode() === 'off' && overlays().veils.length === 0 && overlays().hulls.length === 0);
  check('MODES carries the seven lenses plus off', Object.keys(ps.MODES).join(',') === 'off,rank,tris,draws,tex,mat,bones,alpha', Object.keys(ps.MODES).join(','));
  ps.setMode('tris');
  check('activeMode is tris', ps.activeMode() === 'tris');
  const o = overlays();
  // veils: fountain, ktx, red, lodLow, lodHigh, crowd, keir = 7 ; hulls: the six opaque ones (keir is see-through)
  check('one veil per subject mesh, fabric excluded (7)', o.veils.length === 7, `${o.veils.length}`);
  check('one hull per opaque subject mesh (6)', o.hulls.length === 6, `${o.hulls.length}`);
  check('the fabric (terrain, sky) is untouched in overlay mode', !veilOf(terrain) && !veilOf(sky) && !hullOf(terrain));
  check('a see-through body gets a veil but no hull', !!veilOf(keirMesh) && !hullOf(keirMesh));
  const v = veilOf(fountainMesh), h = hullOf(fountainMesh);
  check('the veil is a 25% transparent tint that rides the original', v && v.material.transparent && v.material.opacity === 0.25 && v.material.depthWrite === false && v.geometry === fountainMesh.geometry, v && JSON.stringify([v.material.transparent, v.material.opacity]));
  check('the veil draws after the original and never raycasts', v && v.renderOrder === 1 && v.raycast({}, []) === undefined && v.userData.perfscopeIgnore === true);
  check('the hull is an inverted (BackSide) node material with a displaced positionNode', h && h.material.side === THREE.BackSide && h.material.isNodeMaterial && !!h.material.positionNode);
  check('every subject is tier 0 by triangles (12–600 tris) → veils wear TIERS[0]', o.veils.every((x) => hex(x.material) === T[0]), o.veils.map((x) => hex(x.material)).join(','));
  const cv = veilOf(crowdMesh);
  check('an instanced original gets an instanced twin sharing its instance buffer', cv && cv.isInstancedMesh && cv.count === 50 && cv.instanceMatrix === crowdMesh.instanceMatrix);
  check('the hidden LOD level is overlaid too (it keeps its VRAM) but stays hidden', !!veilOf(lodHigh) && !lodHigh.visible);
  check('the originals\' materials are never touched', fountainMesh.material.map === bigTex && !fountainMesh.material.name.startsWith('perfscope'));
  check('hull materials are shared per tier (6 hulls, 1 material)', new Set(o.hulls.map((x) => x.material)).size === 1);
}

// ============================================================ tex: the estimate
console.log('PERFSCOPE — texture VRAM estimate (mode tex + the receipt)');
let receipt: any = null;
{ ps.setMode('tex');
  check('activeMode is tex', ps.activeMode() === 'tex');
  check('texture VRAM counts the mip chain: 2400×2100×4 × 4/3 = 26.9 MB → tier 2 (> 24 MB)', hex(veilOf(fountainMesh).material) === T[2], `${hex(veilOf(fountainMesh).material)} want ${T[2]}`);
  check('a flat 4 MB texture is tier 0', hex(veilOf(redMesh).material) === T[0] && hex(veilOf(lodLow).material) === T[0]);
  check('a compressed texture bills its mip payloads (3.6 MB → tier 0)', hex(veilOf(ktxMesh).material) === T[0]);
  // the receipt: the same numbers, written down. The 'copy receipt' button is the product's own route.
  let clip = '';
  // happy-dom's navigator.clipboard is a read-only accessor; copyReceipt falls back to console.log when
  // writeText throws, so both routes land in `clip`
  try { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => { clip = t; } }, configurable: true }); } catch {}
  const _log = console.log; console.log = (...a: any[]) => { if (typeof a[0] === 'string' && a[0].startsWith('{')) clip = a[0]; else _log(...a); };
  const stack = document.createElement('div'); document.body.append(stack);
  const toasts: string[] = [];
  ps.buildPerfPanel(stack, { toast: (m: string) => toasts.push(m) });
  const btn = [...stack.querySelectorAll('button')].find((b) => b.textContent === 'copy receipt') as HTMLElement;
  const url0 = location.href; (window as any).happyDOM.setURL('http://localhost/world?key=secret-door-key&token=secret-token&w=keep');
  check('setup: the page carries a door key and a token in its query', /secret-door-key.*secret-token/.test(location.search), location.href);
  // a hidden tab: the receipt refuses to sample frames, so the click needs no frame window here
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
  btn.click(); for (let i = 0; i < 50 && !clip; i++) await tick();
  await tick();
  (window as any).happyDOM.setURL(url0);
  console.log = _log;
  receipt = clip ? JSON.parse(clip) : null;
  check('the receipt lands on the clipboard and says it is an estimate', receipt?.kind === 'perfscope-receipt' && receipt.estimated === true, clip.slice(0, 80));
  check('the toast counts the subjects (7: five entities, keir, the fabric bucket — no perfscope helpers)', toasts.some((t) => t.includes('7 subjects')), toasts.join(' | '));
  const q = receipt?.quality;
  check('the receipt says what this viewer draws at: the governor\'s numbers and the viewer\'s particle and avatar detail, none of them missing', q?.renderScale === 'auto' && q.particleTier === 'full' && q.avatarDetail === 'full' && q.casterBudget === 2
    && ['fullDetail', 'pixelRatio', 'emitters', 'grass', 'detailShed'].every((k) => k in q), JSON.stringify(q));
  const sub = (label: string) => receipt?.subjects.find((s: any) => s.label.startsWith(label));
  check('fountain: texMB 26.9', sub('fountain')?.texMB === 26.9, String(sub('fountain')?.texMB));
  check('fountain: top texture is 2400x2100 raw 26.9MB', sub('fountain')?.topTex[0] === '2400x2100 raw 26.9MB', String(sub('fountain')?.topTex[0]));
  check('ktxthing: 3.6 MB and not "raw"', sub('ktxthing')?.texMB === 3.6 && sub('ktxthing')?.topTex[0] === '2048x2048 3.6MB', JSON.stringify(sub('ktxthing')?.topTex));
  check('redthing: single-channel bills 1 bpp (4.0 MB)', sub('redthing')?.texMB === 4, String(sub('redthing')?.texMB));
  check('lodthing: the hidden level\'s texture counts (4.0 MB) while its tris do not (12)', sub('lodthing')?.texMB === 4 && sub('lodthing')?.tris === 12 && sub('lodthing')?.meshes === 2, JSON.stringify(sub('lodthing')));
  check('crowd: 50 instances × 12 tris', sub('crowd')?.tris === 600 && sub('crowd')?.instances === 50, JSON.stringify(sub('crowd')));
  check('the label carries the model\'s word (shared/eido.js modelWord: its file name, no extension)', sub('fountain')?.label === 'fountain  (fountain)', sub('fountain')?.label);
  check('the mode select reflects the live mode', (stack.querySelector('select') as HTMLSelectElement).value === 'tex');
  check('the receipt carries no credential anywhere (?key=, ?token=): its page is the origin and path alone', receipt?.page === 'http://localhost/world' && !/secret-/.test(clip), receipt?.page);
  let defined = false;
  try { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { throw new Error('denied'); } }, configurable: true }); defined = true; } catch {}
  toasts.length = 0; let logged = '';
  console.log = (...a: any[]) => { if (typeof a[0] === 'string' && a[0].startsWith('{')) logged = a[0]; else _log(...a); };
  btn.click(); for (let i = 0; i < 50 && !logged; i++) await tick();
  await tick();
  delete (document as any).visibilityState;
  console.log = _log;
  check('a refused clipboard logs the receipt and the toast says so', defined && !!logged
    && toasts.some((t) => t.includes('logged to the console')) && !toasts.some((t) => t.includes('copied')), toasts.join(' | '));
}

// ============================================================ solid
console.log('PERFSCOPE — setSolid / isSolid / applyTint when solid');
{ ps.setMode('tris');
  const before = veilOf(fountainMesh), hullsBefore = overlays().hulls.length;
  check('overlay by default', ps.isSolid() === false && before.material.name.startsWith('perfscope-tint-'));
  ps.setSolid(true);
  prewarm.showUnmade();
  check('isSolid flips', ps.isSolid() === true);
  const v = veilOf(fountainMesh);
  check('the same veil object is kept, its material swapped to the opaque solid', v === before && v.material.name.startsWith('perfscope-solid-') && v.material.transparent === false, v?.material.name);
  check('solid tints the fabric: terrain and sky get veils', !!veilOf(terrain) && !!veilOf(sky), `terrain=${!!veilOf(terrain)} sky=${!!veilOf(sky)}`);
  check('…in the solid material', veilOf(terrain)?.material.name.startsWith('perfscope-solid-') === true);
  check('…but the fabric is never hulled (hull count unchanged)', !hullOf(terrain) && !hullOf(sky) && overlays().hulls.length === hullsBefore, `${overlays().hulls.length} vs ${hullsBefore}`);
  check('veils: 7 subjects + 2 fabric = 9', overlays().veils.length === 9, `${overlays().veils.length}`);
  const cb = [...document.querySelectorAll('input[type=checkbox]')].find((c) => c.closest('label')?.textContent?.includes('solid')) as HTMLInputElement;
  check('the panel\'s solid checkbox follows the state', cb?.checked === true);
  ps.setSolid(false);
  prewarm.showUnmade();
  check('back to overlay: the fabric veils are dropped', !veilOf(terrain) && !veilOf(sky) && overlays().veils.length === 7, `${overlays().veils.length}`);
  check('…and the subject veil is the tint again, same object', veilOf(fountainMesh) === before && before.material.name.startsWith('perfscope-tint-'));
  check('the checkbox follows back', cb?.checked === false);
}

// ============================================================ churn
console.log('PERFSCOPE — scene churn: removed mesh, swapped geometry');
{ const ktxGroup = entities.get('ktxthing');
  scene.remove(ktxGroup);
  const stale = veilOf(ktxMesh);
  ps.setMode('tris');   // a re-sync is what the 3 s census does
  check('a subject churned out of the scene loses its overlays', !veilOf(ktxMesh) && !hullOf(ktxMesh) && stale.parent === null, `${!!veilOf(ktxMesh)}`);
  check('veils now 6, hulls 5', overlays().veils.length === 6 && overlays().hulls.length === 5, `${overlays().veils.length}/${overlays().hulls.length}`);
  const oldVeil = veilOf(fountainMesh);
  fountainMesh.geometry = new THREE.SphereGeometry(1, 8, 6);
  ps.setMode('tris');
  const nv = veilOf(fountainMesh);
  check('a geometry swap rebuilds the twin on the new geometry', nv && nv !== oldVeil && nv.geometry === fountainMesh.geometry && oldVeil.parent === null);
  check('still exactly one veil and one hull on that mesh', overlays(fountainMesh).veils.length === 1 && overlays(fountainMesh).hulls.length === 1);
  scene.add(ktxGroup);
}

// ============================================================ off: teardown
console.log('PERFSCOPE — setMode(off) tears every overlay down');
{ ps.setMode('tris');
  check('(control) overlays present before off', overlays().veils.length === 7 && overlays().hulls.length === 6, `${overlays().veils.length}/${overlays().hulls.length}`);
  ps.setMode('off');
  check('activeMode is off', ps.activeMode() === 'off');
  let ignored = 0; scene.traverse((o: any) => { if (o.userData?.perfscopeIgnore) ignored++; });
  check('off tears every overlay down: 0 veils, 0 hulls, no perfscope child anywhere', overlays().veils.length === 0 && overlays().hulls.length === 0 && ignored === 0, `${overlays().veils.length}/${overlays().hulls.length}/${ignored}`);
  check('the originals still have their own children only', fountainMesh.children.length === 0 && crowdMesh.children.length === 0 && terrain.children.length === 0);
  ps.setMode('bogus' as any);
  check('an unknown mode is off', ps.activeMode() === 'off' && overlays().veils.length === 0);
  ps.setMode('rank'); ps.setMode('off');
  check('on/off again leaves nothing behind', overlays().veils.length === 0 && overlays().hulls.length === 0);
}

// ============================================================ loupe + full teardown
console.log('PERFSCOPE — loupe switch and perfscopeOff');
{ ps.setLoupe(true);
  check('the loupe arms: body.loupe-on and a .perf-loupe card', document.body.classList.contains('loupe-on') && !!document.querySelector('.perf-loupe'));
  const loupeCard = document.querySelector('.perf-loupe') as HTMLElement;
  loupeCard.classList.add('show');
  stub.canvas.dispatchEvent(new Event('pointerleave'));
  check('pointerleave on the canvas hides an unpinned loupe card', !loupeCard.classList.contains('show'));
  ps.setMode('draws');
  check('(control) a mode is on alongside the loupe', ps.activeMode() === 'draws' && overlays().veils.length === 7);
  ps.perfscopeOff();
  check('perfscopeOff: mode off, loupe off, overlays gone', ps.activeMode() === 'off' && !document.body.classList.contains('loupe-on') && overlays().veils.length === 0 && overlays().hulls.length === 0);
}

// ============================================================ drawStats: render.js's measured feed
console.log('DRAWSTATS — render.js measures the main pass through renderer.info');
{ renders.length = 0;
  render.renderWorld();
  let s = render.drawStats();
  const visibleMeshes = () => { let n = 0; const visit = (o: any) => { if (!o.visible) return; if (o.isMesh) n++; for (const c of o.children) visit(c); }; visit(scene); return n; };
  check('renderWorld renders THE scene with THE camera once', renders.length === 1 && renders[0].scene === scene && renders[0].camera === stub.camera);
  check('drawCalls = the visible meshes (8: hidden LOD not drawn)', s.render.drawCalls === 8 && s.render.drawCalls === visibleMeshes(), JSON.stringify(s.render));
  // 4 boxes ×12 + 2 spheres(8,6) ×80 (sky, and the fountain after the churn block's swap) + crowd 600 + terrain 32
  check('triangles = 48 + 160 + 600 + 32 = 840', s.render.triangles === 840, String(s.render.triangles));
  check('passes counts the render calls of that frame', s.render.passes === 1);
  check('batching reports its switch', typeof s.batching.enabled === 'boolean');
  keir.visible = false;
  render.renderWorld(); s = render.drawStats();
  check('a hidden body drops one call and 12 tris — per frame, not cumulative', s.render.drawCalls === 7 && s.render.triangles === 828, JSON.stringify(s.render));
  keir.visible = true;
  ps.setMode('tris');
  render.renderWorld(); s = render.drawStats();
  const extra = shownOverlayMeshes();
  check('with an overlay on, the feed shows what the tool costs: +1 call per shown veil/hull', extra > 0 && s.render.drawCalls === 8 + extra, `${s.render.drawCalls} vs 8+${extra}`);
  ps.setMode('off');
  render.renderWorld(); s = render.drawStats();
  check('off: the feed is back to 8', s.render.drawCalls === 8, String(s.render.drawCalls));
  fountain.userData.lib = 'fountain.glb';   // a library basename on the entity root, inherited by its meshes
  const src = render.drawStats({ sources: true }).sources;
  delete fountain.userData.lib;
  check('sources survey lists the instanced crowd and the library basenames', src.types.some((t: any) => t.type === 'instanced' && t.visibleObjects === 1) && src.types.some((t: any) => t.type === 'other')
    && src.libraries.some((l: any) => l.lib === 'fountain.glb' && l.materialGroups > 0), JSON.stringify(src));
}

console.log('PERFSCOPE — a tier threshold is CROSSED, not reached (tierOf: v > th)');
{ // T.tris[0] is 5000: a subject at exactly 5000 tris is still tier 0; past it is tier 1.
  // PlaneGeometry(w,h,sx,sy) = sx*sy*2 tris → 50x50 = 5000 exactly; 50x51 = 5100.
  const atMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 50, 50), new THREE.MeshStandardMaterial());
  entity('atthreshold', 'library/at.glb', atMesh);
  const overMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 50, 51), new THREE.MeshStandardMaterial());
  entity('overthreshold', 'library/over.glb', overMesh);
  scene.updateMatrixWorld(true);
  ps.setMode('tris');
  check('exactly 5000 tris is still tier 0 (a threshold is crossed, not reached)', hex(veilOf(atMesh)!.material) === T[0], hex(veilOf(atMesh)!.material));
  check('5100 tris is tier 1', hex(veilOf(overMesh)!.material) === T[1], hex(veilOf(overMesh)!.material));
  ps.setMode('off'); }

// ============================================================ switch-on freeze guards (drawWhenMade, bounds, culling, skinned raycast)
console.log('PERFSCOPE — switch-on freeze guards: drawWhenMade, bounds, culling, skinned raycast');
{ const origCompile = stub.renderer.compileAsync;
  let releaseCompile: () => void = () => {};
  const gate = new Promise<void>((r) => { releaseCompile = r; });
  stub.renderer.compileAsync = () => gate;
  try {
    ps.setMode('tris');
    const v = veilOf(fountainMesh)!;
    const gatedOn = v.layers.mask === 0 && prewarm.drawnLayers(v) === 1 && prewarm.stillUnmade() > 0;
    let prevThenFired = 0;
    prewarm.drawWhenMade(v, () => { prevThenFired++; });
    // swapping material while still unmade must not overwrite saved layers with 0 or drop prev.then
    ps.setSolid(true);
    const preserved = v.layers.mask === 0 && prewarm.drawnLayers(v) === 1;
    prewarm.showUnmade();
    const restored = v.layers.mask === 1 && prevThenFired === 1;
    check('drawWhenMade gates new overlays and preserves saved layers and prev.then across double-gating on setSolid(true)',
      gatedOn && preserved && restored, JSON.stringify({ gatedOn, preserved, restored, mask: v.layers.mask, prevThenFired }));
  } finally {
    releaseCompile();
    stub.renderer.compileAsync = origCompile;
    ps.setSolid(false);
    ps.setMode('off');
  }

  // Priority: new parts (P_GATE), arriving avatars (P_GATE), models (P_MODEL), and shadows (P_AMBIENT) all preempt queued low-priority overlays (P_IDLE),
  // and many normal parts share ONE warm job (no per-part frame wait)
  { const { warm, warmStats, P_GATE, P_AMBIENT } = await import('../../client/lib/render/warm-queue.js');
    const order: string[] = []; const mk = () => new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    let releaseFirst: (() => void) | null = null;
    stub.renderer.compileAsync = (o: any) => { order.push(o.name); if (o.name === 'ov0') return new Promise<void>((r) => { releaseFirst = r; }); return Promise.resolve(); };
    const ovs = Array.from({ length: 12 }, (_, i) => { const m = mk(); m.name = 'ov' + i; scene.add(m); return m; });
    const chair = mk(); chair.name = 'chair'; scene.add(chair);
    try {
      for (const o of ovs) prewarm.drawWhenMade(o, undefined, { low: true });
      for (let i = 0; i < 200 && !releaseFirst; i++) await tick();
      let body = false, model = false, shadow = false;
      prewarm.drawWhenMade(chair);
      void warm('avatar', async () => { order.push('BODY'); body = true; }, { p: P_GATE });
      void warm('glb', async () => { order.push('MODEL'); model = true; });
      void warm('shadow', async () => { order.push('SHADOW'); shadow = true; }, { p: P_AMBIENT });
      releaseFirst!();
      for (let i = 0; i < 4000 && !(body && model && shadow && order.includes('chair')); i++) await tick();
      const ci = order.indexOf('chair'), bi = order.indexOf('BODY'), mi = order.indexOf('MODEL'), si = order.indexOf('SHADOW');
      check('priority: new parts, arriving avatars, models, and shadows all run ahead of remaining low-priority overlays',
        ci > 0 && bi > 0 && mi > 0 && si > 0 && Math.max(ci, bi, mi, si) < 5,
        order.join(' '));
      // drain overlays, then verify 30 normal parts share 1 warm job (not 30 separate frame-waiting jobs)
      prewarm.showUnmade();
      for (let i = 0; i < 200 && warmStats().running; i++) await tick();
      const doneBefore = warmStats().done;
      const parts = Array.from({ length: 30 }, (_, i) => { const m = mk(); m.name = 'p' + i; scene.add(m); return m; });
      for (const p of parts) prewarm.drawWhenMade(p);
      for (let i = 0; i < 200 && prewarm.stillUnmade() > 0; i++) await tick();
      for (let i = 0; i < 40 && warmStats().running; i++) await tick();
      const jobsAdded = warmStats().done - doneBefore;
      check('normal new parts share one warm job (no per-part frame wait across 30 parts)',
        prewarm.stillUnmade() === 0 && jobsAdded <= 2,
        JSON.stringify({ unmade: prewarm.stillUnmade(), jobsAdded }));
      for (const p of parts) scene.remove(p);
    } finally {
      releaseFirst?.();
      prewarm.showUnmade();
      stub.renderer.compileAsync = origCompile;
      for (const o of [...ovs, chair]) scene.remove(o);
    }
  }

  // Mid-compile swap: hovering a mesh while its initial drawWhenMade compile is in-flight compiles the new material before unhiding
  { const seen: string[] = []; const resolvers: Array<() => void> = [];
    stub.renderer.compileAsync = (o: any) => { seen.push(o.material.name); return new Promise<void>((r) => resolvers.push(r)); };
    const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    m.material.name = 'thin'; const thick = new THREE.MeshBasicMaterial(); thick.name = 'thick';
    scene.add(m);
    try {
      prewarm.drawWhenMade(m, undefined, { low: true });
      for (let i = 0; i < 200 && !resolvers.length; i++) await tick();
      prewarm.swapWhenMade(m, thick);
      resolvers.shift()!();   // finish compiling 'thin'
      for (let i = 0; i < 200 && seen.length < 2; i++) await tick();
      const stayedHiddenForThick = m.layers.mask === 0 && seen.join(',') === 'thin,thick';
      if (resolvers.length) resolvers.shift()!();   // finish compiling 'thick'
      for (let i = 0; i < 200 && m.layers.mask === 0; i++) await tick();
      check('mid-compile swap keeps mesh hidden until the swapped material finishes compiling',
        stayedHiddenForThick && m.layers.mask === 1 && m.material === thick,
        JSON.stringify({ seen, stayedHiddenForThick, mask: m.layers.mask, mat: m.material.name }));
    } finally {
      while (resolvers.length) resolvers.shift()!();
      prewarm.showUnmade();
      stub.renderer.compileAsync = origCompile;
      scene.remove(m);
    }
  }

  // Zero-blink swap: swapping a visible overlay keeps it visible (layers.mask === 1) with its old material while compiling,
  // and swapping back to an already-compiled material happens synchronously with 0 compileAsync calls
  { const resolvers: Array<() => void> = [];
    let compileCount = 0;
    stub.renderer.compileAsync = () => { compileCount++; return new Promise<void>((r) => resolvers.push(r)); };
    try {
      ps.setMode('tris');
      const v = veilOf(fountainMesh)!;
      const origMat = v.material;
      prewarm.showUnmade();
      while (resolvers.length) resolvers.shift()!();
      for (let i = 0; i < 40; i++) await tick();
      compileCount = 0;
      // swap to solid material: must stay visible with origMat while compiling
      ps.setSolid(true);
      const stayedVisible = v.layers.mask === 1 && v.material === origMat;
      for (let i = 0; i < 60 && !resolvers.length; i++) await tick();
      for (let i = 0; i < 60 && v.material === origMat; i++) {
        const next = resolvers.shift();
        if (next) next();
        await tick();
      }
      const swappedAfter = v.layers.mask === 1 && v.material !== origMat && compileCount >= 1;
      // swap back to origMat (already compiled): must swap synchronously with 0 compileAsync calls and stay visible
      compileCount = 0;
      ps.setSolid(false);
      const backInstant = v.layers.mask === 1 && v.material === origMat && compileCount === 0;
      check('swapWhenMade keeps overlay visible (no blink) while compiling new material, and swaps back synchronously with 0 compiles',
        stayedVisible && swappedAfter && backInstant,
        JSON.stringify({ stayedVisible, swappedAfter, backInstant, compileCount, mask: v.layers.mask }));
    } finally {
      while (resolvers.length) resolvers.shift()!();
      prewarm.showUnmade();
      stub.renderer.compileAsync = origCompile;
      ps.setSolid(false);
      ps.setMode('off');
    }
  }

  // Priority: hover swapWhenMade (P_AMBIENT) jumps ahead of queued P_IDLE background overlays
  { const order: string[] = [];
    const bg = [1, 2, 3].map((i) => { const x = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()); x.name = `bg${i}`; scene.add(x); return x; });
    const hov = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()); hov.name = 'hov'; scene.add(hov);
    const thickMat = new THREE.MeshBasicMaterial(); thickMat.name = 'thick';
    stub.renderer.compileAsync = (o: any) => { order.push(o.name); return Promise.resolve(); };
    try {
      for (const b of bg) prewarm.drawWhenMade(b, undefined, { low: true });
      prewarm.swapWhenMade(hov, thickMat);
      for (let i = 0; i < 60 && order.length < 4; i++) await tick();
      check('swapWhenMade (hover) jumps ahead of queued P_IDLE background overlays',
        order.indexOf('hov') >= 0 && order.indexOf('hov') < order.indexOf('bg3'), JSON.stringify(order));
    } finally {
      prewarm.showUnmade();
      stub.renderer.compileAsync = origCompile;
      for (const x of [...bg, hov]) scene.remove(x);
    }
  }

  const skinGeo = new THREE.BoxGeometry(1, 2, 1);
  const vCount = skinGeo.attributes.position.count;
  skinGeo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(vCount * 4), 4));
  const weights = new Float32Array(vCount * 4);
  for (let i = 0; i < vCount; i++) weights[i * 4] = 1;
  skinGeo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));
  const rootBone = new THREE.Bone(); rootBone.position.set(0, 0, 0);
  const headBone = new THREE.Bone(); headBone.position.set(0, 1.7, 0);
  rootBone.add(headBone);
  const avatar = new THREE.Group(); avatar.userData.who = 'skintest';
  avatar.position.set(0, 0.8, 2);
  const skinned = new THREE.SkinnedMesh(skinGeo, new THREE.MeshStandardMaterial());
  skinned.add(rootBone);
  skinned.bind(new THREE.Skeleton([rootBone, headBone]));
  const customFrustum = () => true;
  skinned.frustumCulled = true;
  (skinned as any).intersectsFrustum = customFrustum;
  avatar.add(skinned);
  scene.add(avatar);
  scene.updateMatrixWorld(true);

  const origExpand = THREE.Box3.prototype.expandByObject;
  const origSkinBox = THREE.SkinnedMesh.prototype.computeBoundingBox;
  const origSkinRay = THREE.SkinnedMesh.prototype.raycast;
  const origRect = stub.canvas.getBoundingClientRect.bind(stub.canvas);
  let expandCalls = 0, skinBoxCalls = 0, skinRayCalls = 0;
  THREE.Box3.prototype.expandByObject = function (...a: any[]) { expandCalls++; return origExpand.apply(this, a); };
  THREE.SkinnedMesh.prototype.computeBoundingBox = function (...a: any[]) { skinBoxCalls++; return origSkinBox.apply(this, a); };
  THREE.SkinnedMesh.prototype.raycast = function (...a: any[]) { skinRayCalls++; return origSkinRay.apply(this, a); };
  stub.canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 640, height: 360 } as any);
  try {
    ps.setMode('tris');
    const offOk = expandCalls === 0 && skinBoxCalls === 0;
    const olCb = [...document.querySelectorAll('input[type=checkbox]')].find((c) => c.closest('label')?.textContent?.includes('bounds outlines')) as HTMLInputElement;
    olCb.checked = true; olCb.dispatchEvent(new Event('change'));
    const hasHelpers = scene.children.some((c: any) => c.type === 'Box3Helper');
    const onOk = expandCalls === 0 && skinBoxCalls === 0 && hasHelpers;
    olCb.checked = false; olCb.dispatchEvent(new Event('change'));
    check('bounds: 0 expandByObject/SkinnedMesh.computeBoundingBox calls when outlinesOn is false or true (no overlay recursion)',
      offOk && onOk, JSON.stringify({ expandCalls, skinBoxCalls, hasHelpers }));

    const sv = veilOf(skinned), sh = hullOf(skinned);
    check('skinned overlay inherits frustumCulled and intersectsFrustum from parent mesh',
      sv?.isSkinnedMesh && sv.frustumCulled === true && sv.intersectsFrustum === customFrustum
        && sh?.isSkinnedMesh && sh.frustumCulled === true && sh.intersectsFrustum === customFrustum,
      JSON.stringify({ v: sv?.frustumCulled, vf: sv?.intersectsFrustum === customFrustum, h: sh?.frustumCulled, hf: sh?.intersectsFrustum === customFrustum }));

    ps.setLoupe(true);
    stub.canvas.dispatchEvent(new MouseEvent('click', { clientX: 320, clientY: 180 }));
    const loupeCard = document.querySelector('.perf-loupe') as HTMLElement;
    const hitName = loupeCard?.querySelector('.pl-name')?.textContent?.trim();
    check('castAt performs 0 SkinnedMesh.prototype.raycast calls while still identifying the skinned avatar',
      skinRayCalls === 0 && loupeCard?.classList.contains('pinned') && hitName === 'skintest',
      JSON.stringify({ skinRayCalls, pinned: loupeCard?.classList.contains('pinned'), hitName }));
  } finally {
    THREE.Box3.prototype.expandByObject = origExpand;
    THREE.SkinnedMesh.prototype.computeBoundingBox = origSkinBox;
    THREE.SkinnedMesh.prototype.raycast = origSkinRay;
    stub.canvas.getBoundingClientRect = origRect;
    ps.perfscopeOff();
    scene.remove(avatar);
  }
}

S.done();
