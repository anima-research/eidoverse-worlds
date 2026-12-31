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

// ---- inspection helpers: screen-space mask + full-screen quad (zero cloned overlay meshes)
const dbg = () => ps.perfScopeDebug();
const tierOf = (mesh: any) => { const t = dbg().tierOfMesh.get(mesh); return t ? t - 1 : -1; };
const inMask = (mesh: any) => dbg().idOf.has(mesh);
const clonedOverlays = (root: any = scene) => { const out: any[] = []; root.traverse((o: any) => { if (o.isMesh && o.userData?.perfscopeIgnore && o !== dbg().quad) out.push(o); }); return out; };

// statsOf: one tree's numbers, as the avatar stamp sends them (avatar-thumbnail.js; avatar-stamp-test S2 holds the wiring)
{ const shared = new THREE.MeshStandardMaterial({ map: flatTex }), glassy = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.5 });
  const body = new THREE.Group(); body.add(new THREE.Mesh(box(), shared), new THREE.Mesh(box(), shared), new THREE.Mesh(box(), glassy));
  const s = ps.statsOf(body, 'body');
  check('statsOf: 3 boxes, 2 materials (one see-through), one 4 MB texture → 36 tris, 18 draws (a box is 6 groups), 2 mats, 1 alpha, 0 bones, 4 MB',
    s.tris === 36 && s.draws === 18 && s.mats === 2 && s.alpha === 1 && s.bones === 0 && s.texMB === 4, JSON.stringify(s)); }

// ============================================================ off → tris
console.log('PERFSCOPE — modes: off, tris');
{ check('starts off, no mask pass or quad', ps.activeMode() === 'off' && dbg().activeCount === 0 && !dbg().quad?.parent);
  check('MODES carries the seven lenses plus off', Object.keys(ps.MODES).join(',') === 'off,rank,tris,draws,tex,mat,bones,alpha', Object.keys(ps.MODES).join(','));
  ps.setMode('tris');
  for (let i = 0; i < 20 && dbg().readyMeshes.length < 7; i++) await tick();
  check('activeMode is tris', ps.activeMode() === 'tris');
  check('7 subject meshes in mask, fabric excluded, 0 cloned overlay meshes', dbg().activeCount === 7 && dbg().readyMeshes.length === 7 && clonedOverlays().length === 0, `${dbg().activeCount}/${dbg().readyMeshes.length}/${clonedOverlays().length}`);
  check('the fabric (terrain, sky) is untouched in overlay mode', !inMask(terrain) && !inMask(sky));
  check('a see-through body is included in the mask', inMask(keirMesh));
  const q = dbg().quad;
  check('one full-screen quad (renderOrder 97, perfscopeIgnore) and one shared maskMat (allowOverride false)', !!q?.parent && q.renderOrder === 97 && q.raycast({}, []) === undefined && q.userData.perfscopeIgnore === true && dbg().maskMat?.isNodeMaterial === true && dbg().maskMat?.allowOverride === false);
  // Every tier colour baked into the quad's TSL colorNode must be a real Vector3 (vec3(Color) leaves x/y/z undefined → black in WGSL)
  { const { stack, setCurrentStack, getCurrentStack } = await import('../../client/node_modules/three/build/three.tsl.js');
    const s = stack(), prev = getCurrentStack(), vecs: any[] = [], seen = new Set();
    const walk = (n: any) => { if (!n || typeof n !== 'object' || seen.has(n)) return; seen.add(n);
      if (n.node) walk(n.node);
      if (n.isConstNode && n.value?.isVector3) vecs.push(n.value);
      if (typeof n.jsFunc === 'function') { try { walk(n.jsFunc([], null)); } catch {} }
      for (const v of Object.values(n)) walk(v); };
    setCurrentStack(s);
    try { walk(q.material.colorNode); for (let i = 0; i < s.nodes.length; i++) walk(s.nodes[i]); } finally { setCurrentStack(prev); }
    const hasAll = ps.TIERS.every((hex: string) => { const c = new THREE.Color(hex); return vecs.some((v) => Math.abs(v.x - c.r) < 1e-4 && Math.abs(v.y - c.g) < 1e-4 && Math.abs(v.z - c.b) < 1e-4); });
    check('quad colorNode carries all 5 tier colours as real Vector3 constants (not vec3(Color) which compiles black)', hasAll, `vecs=${vecs.length}`); }
  check('overlay mode uses 25% veilAlpha', dbg().veilAlpha === 0.25, String(dbg().veilAlpha));
}

// ============================================================ tex: the estimate
console.log('PERFSCOPE — texture VRAM estimate (mode tex + the receipt)');
let receipt: any = null;
{ ps.setMode('tex');
  check('texture VRAM counts the mip chain: 2400×2100×4 × 4/3 = 26.9 MB → tier 2 (> 24 MB)', tierOf(fountainMesh) === 2, `${tierOf(fountainMesh)} want 2`);
  check('a flat 4 MB texture is tier 0', tierOf(redMesh) === 0 && tierOf(lodLow) === 0);
  check('a compressed texture bills its mip payloads (3.6 MB → tier 0)', tierOf(ktxMesh) === 0);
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
  check('overlay by default', ps.isSolid() === false && dbg().veilAlpha === 0.25);
  ps.setSolid(true);
  for (let i = 0; i < 20 && dbg().readyMeshes.length < 9; i++) await tick();
  check('isSolid flips and sets veilAlpha to 1', ps.isSolid() === true && dbg().veilAlpha === 1);
  check('solid tints the fabric: terrain and sky enter the mask', inMask(terrain) && inMask(sky), `terrain=${inMask(terrain)} sky=${inMask(sky)}`);
  const cb = [...document.querySelectorAll('input[type=checkbox]')].find((c) => c.closest('label')?.textContent?.includes('solid')) as HTMLInputElement;
  check('the panel\'s solid checkbox follows the state', cb?.checked === true);
  ps.setSolid(false);
  check('back to overlay: fabric dropped and veilAlpha back to 0.25', !inMask(terrain) && !inMask(sky) && dbg().activeCount === 7 && dbg().veilAlpha === 0.25, `${dbg().activeCount}`);
  check('the checkbox follows back', cb?.checked === false);
}

// ============================================================ churn
console.log('PERFSCOPE — scene churn: removed mesh');
{ const ktxGroup = entities.get('ktxthing');
  scene.remove(ktxGroup);
  ps.setMode('tris');   // a re-sync is what the 3 s census does
  check('a subject churned out of the scene is dropped from the mask', !inMask(ktxMesh) && dbg().activeCount === 6, `${dbg().activeCount}`);
  fountainMesh.geometry = new THREE.SphereGeometry(1, 8, 6);
  ps.setMode('tris');
  scene.add(ktxGroup);
}

// ============================================================ off: teardown
console.log('PERFSCOPE — setMode(off) tears down mask pass and quad');
{ ps.setMode('tris');
  ps.setMode('off');
  check('activeMode is off', ps.activeMode() === 'off');
  let ignored = 0; scene.traverse((o: any) => { if (o.userData?.perfscopeIgnore) ignored++; });
  check('off removes quad and clears mask: 0 active, 0 perfscope children anywhere', dbg().activeCount === 0 && !dbg().quad?.parent && ignored === 0, `${dbg().activeCount}/${ignored}`);
  ps.setMode('bogus' as any);
  check('an unknown mode is off', ps.activeMode() === 'off' && dbg().activeCount === 0);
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
  ps.perfscopeOff();
  check('perfscopeOff: mode off, loupe off, mask gone', ps.activeMode() === 'off' && !document.body.classList.contains('loupe-on') && dbg().activeCount === 0 && !dbg().quad?.parent);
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
  for (let i = 0; i < 20 && dbg().readyMeshes.length < 7; i++) await tick();
  // Wireframe/flat view safety + restore check: scene.overrideMaterial is cleared during mask pass and every material/layer is restored
  const wireMat = new THREE.MeshBasicMaterial({ wireframe: true });
  scene.overrideMaterial = wireMat;
  const origMat = fountainMesh.material, origLayer = fountainMesh.layers.mask;
  let maskSawOverride = null as any;
  const origRender = stub.renderer.render.bind(stub.renderer);
  stub.renderer.render = (sc: any, cam: any) => { if (stub.renderer.getRenderTarget?.()) maskSawOverride = sc.overrideMaterial; return origRender(sc, cam); };
  try { render.renderWorld(); } finally { stub.renderer.render = origRender; }
  const wireRestored = scene.overrideMaterial === wireMat && maskSawOverride === null && fountainMesh.material === origMat && fountainMesh.layers.mask === origLayer;
  scene.overrideMaterial = null;
  s = render.drawStats();
  check('with perf-lens on, main pass adds only +1 call (the full-screen quad, zero cloned meshes)', s.render.drawCalls === 9 && dbg().shown === true, `${s.render.drawCalls} shown=${dbg().shown}`);
  check('drawPerfMask clears scene.overrideMaterial (wireframe-safe) and restores override, materials, and layers afterward', wireRestored, JSON.stringify({ maskSawOverride: !!maskSawOverride, matBack: fountainMesh.material === origMat, layerBack: fountainMesh.layers.mask === origLayer }));

  // Meshes whose material has visible: false are excluded from collect/mask
  const invisMat = new THREE.MeshStandardMaterial(); invisMat.visible = false;
  const invisMesh = new THREE.Mesh(box(), invisMat);
  const invisEnt = entity('invis', 'library/invis.glb', invisMesh);
  ps.setMode('tris');
  check('a mesh with material.visible = false is excluded from the perf-lens mask', !inMask(invisMesh));
  scene.remove(invisEnt); entities.delete('invis'); entityMeta.delete('invis');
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
  check('exactly 5000 tris is still tier 0 (a threshold is crossed, not reached)', tierOf(atMesh) === 0, String(tierOf(atMesh)));
  check('5100 tris is tier 1', tierOf(overMesh) === 1, String(tierOf(overMesh)));
  ps.setMode('off'); }

// ============================================================ screen-space mask pre-warm, instant hover, bounds & coarse skinned raycast
console.log('PERFSCOPE — screen-space mask pre-warm, instant hover, bounds & coarse skinned raycast');
{ const origCompile = stub.renderer.compileAsync;
  const freshMesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
  entity('freshwarm', 'library/fresh.glb', freshMesh);
  scene.updateMatrixWorld(true);
  let releaseCompile: () => void = () => {};
  const gate = new Promise<void>((r) => { releaseCompile = r; });
  let compiles = 0, rtDuringCompile: any = 'unset';
  stub.renderer.compileAsync = () => { compiles++; rtDuringCompile = stub.renderer.getRenderTarget(); return gate; };
  try {
    ps.setMode('tris');
    for (let i = 0; i < 20 && compiles === 0; i++) await tick();
    const heldOut = inMask(freshMesh) && !dbg().readyMeshes.includes(freshMesh);
    // An ordinary frame rendered while compileAsync is pending must draw to the screen (rt === null), not into mask
    const rtBeforeFrame = stub.renderer.getRenderTarget();
    // Changing solid or mode compiles 0 times (just updates uniforms / maps)
    const cBefore = compiles;
    ps.setSolid(true);
    ps.setSolid(false);
    ps.setMode('tex');
    const zeroSwapCompiles = compiles === cBefore;
    releaseCompile();
    for (let i = 0; i < 40 && !dbg().readyMeshes.includes(freshMesh); i++) await tick();
    const readyAfter = dbg().readyMeshes.includes(freshMesh);
    check('maskMat pre-warm binds mask for compileAsync, restores screen target before awaiting, and solid/mode toggles trigger 0 extra compiles',
      heldOut && rtDuringCompile !== null && rtBeforeFrame === null && zeroSwapCompiles && readyAfter,
      JSON.stringify({ heldOut, rtDuringCompile: !!rtDuringCompile, rtBeforeFrame, zeroSwapCompiles, readyAfter, compiles }));
  } finally {
    releaseCompile();
    stub.renderer.compileAsync = origCompile;
    ps.setSolid(false);
    ps.setMode('off');
    scene.remove(entities.get('freshwarm'));
    entities.delete('freshwarm');
  }

  // Priority: P_GATE / P_MODEL / P_AMBIENT all preempt P_IDLE
  { const { warm, P_GATE, P_MODEL, P_AMBIENT, P_IDLE } = await import('../../client/lib/render/warm-queue.js');
    const order: string[] = [];
    let releaseFirst: (() => void) | null = null;
    void warm('idle0', () => new Promise<void>((r) => { order.push('idle0'); releaseFirst = r; }), { p: P_IDLE });
    for (let i = 0; i < 40 && !releaseFirst; i++) await tick();
    void warm('idle1', async () => { order.push('idle1'); }, { p: P_IDLE });
    void warm('shadow', async () => { order.push('SHADOW'); }, { p: P_AMBIENT });
    void warm('model', async () => { order.push('MODEL'); }, { p: P_MODEL });
    void warm('part', async () => { order.push('PART'); }, { p: P_GATE });
    releaseFirst!();
    for (let i = 0; i < 200 && order.length < 5; i++) await tick();
    check('P_GATE, P_MODEL, and P_AMBIENT all run ahead of queued P_IDLE work',
      order.join(',') === 'idle0,PART,MODEL,SHADOW,idle1', order.join(','));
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
    check('bounds: 0 expandByObject/SkinnedMesh.computeBoundingBox calls when outlinesOn is false or true',
      offOk && onOk, JSON.stringify({ expandCalls, skinBoxCalls, hasHelpers }));

    ps.setLoupe(true);
    let hoverCompiles = 0;
    stub.renderer.compileAsync = () => { hoverCompiles++; return Promise.resolve(); };
    stub.canvas.dispatchEvent(new MouseEvent('click', { clientX: 320, clientY: 180 }));
    const loupeCard = document.querySelector('.perf-loupe') as HTMLElement;
    const hitName = loupeCard?.querySelector('.pl-name')?.textContent?.trim();
    const hotSet = dbg().hotId > 0 && dbg().hotId === dbg().idOf.get(skinned);
    check('castAt performs 0 SkinnedMesh.prototype.raycast calls and sets hotId synchronously with 0 shader compiles',
      skinRayCalls === 0 && loupeCard?.classList.contains('pinned') && hitName === 'skintest' && hotSet && hoverCompiles === 0,
      JSON.stringify({ skinRayCalls, pinned: loupeCard?.classList.contains('pinned'), hitName, hotId: dbg().hotId, hoverCompiles }));

    // Nearest-first sort: with a far skinned body added before a near skinned body (different bone counts so distinct keys),
    // camPos must not be clobbered by meshWorldBox's scratch _v — the near body compiles first
    ps.perfscopeOff();
    const mkSkinned = (who: string, z: number, nBones: number) => {
      const g = new THREE.BoxGeometry(1, 2, 1);
      const vc = g.attributes.position.count;
      g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(vc * 4), 4));
      const w = new Float32Array(vc * 4); for (let i = 0; i < vc; i++) w[i * 4] = 1;
      g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(w, 4));
      const bones = Array.from({ length: nBones }, (_, i) => { const b = new THREE.Bone(); b.position.set(0, i * 0.5, 0); return b; });
      for (let i = 1; i < bones.length; i++) bones[i - 1].add(bones[i]);
      const grp = new THREE.Group(); grp.userData.who = who; grp.position.set(0, 0, z);
      const sm = new THREE.SkinnedMesh(g, new THREE.MeshStandardMaterial()); sm.name = who;
      sm.add(bones[0]); sm.bind(new THREE.Skeleton(bones));
      grp.add(sm); scene.add(grp);
      return { grp, sm };
    };
    const farBody = mkSkinned('farbody', -40, 3);
    const nearBody = mkSkinned('nearbody', 4, 4); // camera is at (0, 1.6, 6)
    scene.updateMatrixWorld(true);
    const order: string[] = [];
    stub.renderer.compileAsync = (o: any) => { order.push(o.name); return Promise.resolve(); };
    try {
      ps.setMode('tris');
      for (let i = 0; i < 40 && !(order.includes('nearbody') && order.includes('farbody')); i++) await tick();
      check('toWarm sorts skinned bodies nearest-to-camera first (camPos not aliased with meshWorldBox _v)',
        order.includes('nearbody') && order.includes('farbody') && order.indexOf('nearbody') < order.indexOf('farbody'),
        order.join(','));
    } finally {
      ps.perfscopeOff();
      scene.remove(farBody.grp, nearBody.grp);
    }

    // Priority check: perf mask queues at P_IDLE so a P_GATE job queued right after runs ahead of it
    {
      const { warm, P_GATE } = await import('../../client/lib/render/warm-queue.js');
      let gateResolve!: () => void;
      const gateP = new Promise<void>((r) => { gateResolve = r; });
      const blocker = warm('blocker', () => gateP, { p: P_GATE });
      const seq: string[] = [];
      const pMesh = new THREE.Mesh(new THREE.OctahedronGeometry(1, 2), new THREE.MeshStandardMaterial()); pMesh.name = 'prio-mesh';
      const pEnt = entity('priothing', 'library/prio.glb', pMesh);
      stub.renderer.compileAsync = (o: any) => { seq.push(`perf:${o.name}`); return Promise.resolve(); };
      ps.setMode('tris');
      const high = warm('high-gate', () => { seq.push('gate'); return Promise.resolve(); }, { p: P_GATE });
      gateResolve();
      await Promise.all([blocker, high]);
      for (let i = 0; i < 20 && !seq.some((x) => x.startsWith('perf:')); i++) await tick();
      check('perf mask warms at P_IDLE so a P_GATE job runs ahead of it',
        seq.includes('gate') && seq.some((x) => x.startsWith('perf:')) && seq.indexOf('gate') < seq.findIndex((x) => x.startsWith('perf:')),
        seq.join(','));
      ps.perfscopeOff();
      scene.remove(pEnt); entities.delete('priothing'); entityMeta.delete('priothing');
    }
  } finally {
    stub.renderer.compileAsync = origCompile;
    THREE.Box3.prototype.expandByObject = origExpand;
    THREE.SkinnedMesh.prototype.computeBoundingBox = origSkinBox;
    THREE.SkinnedMesh.prototype.raycast = origSkinRay;
    stub.canvas.getBoundingClientRect = origRect;
    ps.perfscopeOff();
    scene.remove(avatar);
  }
}

S.done();
