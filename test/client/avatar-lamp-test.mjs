import { GlobalRegistrator } from '@happy-dom/global-registrator';
GlobalRegistrator.register();
// happy-dom has no 2D canvas context, and the Avatar's nameplate draws text: every call returns a self-chaining stub.
HTMLCanvasElement.prototype.getContext = function () {
  const anything = new Proxy(function () {}, {
    get: (_t, k) => (k === 'width' ? 100 : anything),
    apply: () => anything,
    set: () => true,
  });
  return new Proxy({}, {
    get: (_t, k) => (k === 'measureText' ? () => ({ width: 100 }) : anything),
    set: () => true,
  });
};
import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { suite } from "../gate/suite.ts";
// import.meta.dir is a filesystem path; a `file:` URL string reaches readFile as a literal name.
const HERE = import.meta.dir;
const here = (p) => `${HERE}/${p.replace(/^\.\//, '')}`;
plugin({
  name: 'core-stub',
  setup(build) {
    stubResolve(build, /^(\.\.?\/)+core\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
    stubResolve(build, /^(\.\.?\/)+base\.js$/, () => ({ path: here('../stubs/core-stub.mjs') }));
    stubResolve(build, /^(\.\.?\/)+assets\.js$/, () => ({ path: here('../stubs/assets-stub.mjs') }));
    stubResolve(build, /^(\.\.?\/)+(render\/)?load-work\.js$/, () => ({ path: here('../stubs/load-work-stub.mjs') }));
  },
});
const { THREE, scene, renderer, camera } = await import('../stubs/core-stub.mjs');
const { Avatar } = await import('../../client/lib/avatar/avatar.js');
const { requestLight, releaseOwner, updateRequest, rigDebug, updateRig }
  = await import('../../client/lib/render/light-rig.js');

const S = suite("avatar-lamp");
const check = (name, ok, note) => S.check(name, ok, note);

function glowingVrm() {
  const scene = new THREE.Object3D();
  const mat = new THREE.MeshStandardMaterial({ name: 'lampglass' });
  mat.emissive = new THREE.Color(1, 0.72, 0.25);
  mat.emissiveIntensity = 3;
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.02, 8, 8), mat);
  mesh.name = 'lamp';
  scene.add(mesh);
  return {
    scene, mat, mesh,
    humanoid: { getNormalizedBoneNode: () => null },
    springBoneManager: { joints: [], reset() {}, setInitState() {} },
    expressionManager: null,
    update() {},
  };
}

console.log('\nTHE AVATAR ITSELF -- build-new -> dispose-old, and pool -> rewear');
{
  const lampsOf = (owner) => rigDebug().requests.filter((r) => r.key.startsWith(`lamp:${owner}`)).length;
  const mine = (id) => rigDebug().requests.filter((r) => r.key.includes(`body:${id}`)).length;

  const v1 = glowingVrm();
  const oldBody = new Avatar('mythos', v1, {});
  check('a glowing body registers a lamp', mine('mythos') === 1, `${mine('mythos')}`);
  const v2 = glowingVrm();
  const newBody = new Avatar('mythos', v2, {});
  check('...and the second body of the same identity registers its own',
        mine('mythos') === 2, `${mine('mythos')}`);
  oldBody.dispose();
  check('B2: disposing the OLD body leaves the new body lit',
        mine('mythos') === 1, `${mine('mythos')} requests left`);
  check('...and it is the NEW body\'s request that survived',
        lampsOf(newBody._lampOwner) === 1);

  newBody.update?.(1 / 60, performance.now());
  v2.mat.emissiveIntensity = 0.3;
  newBody.dispose();
  check('B3: dispose RESTORES the authored emissive before pooling',
        v2.mat.emissiveIntensity === 3, `left at ${v2.mat.emissiveIntensity}`);
  const rewear = new Avatar('mythos', v2, {});
  check('...so a rewear of the pooled body still gets a lamp',
        rewear._lamps.length === 1, `${rewear._lamps.length} lamps`);
  rewear.dispose();
  check('(cleanup) no lamp requests survive the last dispose', mine('mythos') === 0);
}

console.log('\nAUTHORED ZERO -- a lamp glass written dark stays dark');
{
  const v = glowingVrm();
  v.mat.emissiveIntensity = 0;
  const body = new Avatar('nyx', v, {});
  body.update(1 / 60, 250);
  const breathed = v.mat.emissiveIntensity;
  body.dispose();
  check('A lamp glass that starts at brightness 0 is still at 0 after one breath.', breathed === 0, `breathed at ${breathed}`);
  check('Disposing the avatar leaves that brightness at 0, not 1.', v.mat.emissiveIntensity === 0, `left at ${v.mat.emissiveIntensity}`);
}

console.log('\nLAMP LIFECYCLE -- the rig\'s own contract');
{
  const before = rigDebug().requests.length;
  requestLight('lamp:body:mythos:1:0', { owner: 'body:mythos:1', intensity: 10 });
  requestLight('lamp:body:mythos:2:0', { owner: 'body:mythos:2', intensity: 10 });
  const both = rigDebug().requests.length - before;
  check('two bodies of one identity hold two distinct requests', both === 2, `${both}`);
  releaseOwner('body:mythos:1');
  const left = rigDebug().requests.filter((r) => /mythos:2/.test(r.key)).length;
  check('disposing the old body leaves the new body\'s lamp alive', left === 1,
        `${left} left`);
  releaseOwner('body:mythos:2');

  requestLight('lamp:body:janus:0', { owner: 'body:janus', intensity: 10 });
  releaseOwner('body:janus');
  check('(control) a SHARED owner key does take the other body down',
        rigDebug().requests.filter((r) => /janus/.test(r.key)).length === 0);

  requestLight('probe:0', { owner: 'probe', intensity: 5 });
  updateRig(performance.now());
  check('(setup) a rig pass clears the assignment flag',
        rigDebug().assignDirty === false, `${rigDebug().assignDirty}`);
  updateRequest('probe:0', { intensity: 7 });
  check('an intensity patch does not force reassignment',
        rigDebug().assignDirty === false, `dirty became ${rigDebug().assignDirty}`);
  updateRequest('probe:0', { keep: true });
  check('...but a TIER patch does', rigDebug().assignDirty === true);
  releaseOwner('probe');
}

console.log('\nBODIES MEET THE GROUND AS THINGS DO -- a caster in the one budget; the blob only without a real shadow (R 12-07)');
{ const { settings } = await import('../../client/lib/settings.js');
  const { casterCasting, setCasterBudget } = await import('../../client/lib/render/light-rig.js');
  const { casterDebug } = await import('../../client/lib/render/casters.js');
  const { camera } = await import('../stubs/core-stub.mjs');
  camera.position.set(0, 1.6, 4); camera.lookAt(0, 1, 0); camera.updateMatrixWorld(true);
  const plainVrm = () => {
    const scene = new THREE.Object3D();
    for (const [name, h] of [['body_main', 1.7], ['wings', 1.2]]) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.5, h, 0.3), new THREE.MeshStandardMaterial());
      m.name = name; m.position.y = h / 2; scene.add(m);
    }
    return { scene, humanoid: { getNormalizedBoneNode: () => null }, springBoneManager: { joints: [], reset() {}, setInitState() {} }, expressionManager: null, update() {} };
  };
  let t = performance.now() + 10000;
  // a task boundary per pass, not a timed wait: the caster's depth warm settles between passes
  const nextTask = () => new Promise((go) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); go(); }; c.port2.postMessage(0); });
  const passes = async (n = 8) => { for (let i = 0; i < n; i++) { t += 400; updateRig(t); scene.onBeforeRender?.(renderer, scene, camera, null); await nextTask(); } };   // a frame: the rig, then the first view, where the lamps' maps are drawn
  const av = new Avatar('walker', plainVrm(), {});
  // Mutation: `actions` a plain {}. A pose is somebody else's to write, and one that throws here stops everybody after it.
  let threw = ''; try { for (const n of ['constructor', '__proto__', 'toString']) av.setClip(n); } catch (e) { threw = String(e?.message ?? e); }
  check('a clip named like something every object has is only an unknown clip', !threw, threw);
  const mesh = (n) => { let f = null; av.vrm.scene.traverse((o) => { if (o.name === n) f = o; }); return f; };
  // the ground cue: the projected decal, or the flat sprite past the decal's cap (either one)
  const blob = async () => { av.update(1 / 60, t); return av.shadow.visible || av.groundDecal.visible; };
  const row = () => casterDebug().casterList.find((c) => c.body && c.id.startsWith('body:walker'));
  setCasterBudget(24); await passes();
  check('G1 a body is a caster in the one budget: ranked, seated, its body casting and its wings not, and on the body render layer (2), which point lamps\' shadowCasterMask leaves out',
    !!row() && casterCasting(av._casterId) && mesh('body_main').castShadow === true && mesh('wings').castShadow === false && mesh('body_main').userData.renderLayers === 2,
    { row: row(), main: mesh('body_main').castShadow, wings: mesh('wings').castShadow, layers: mesh('body_main').userData.renderLayers });
  check('G2 a seated body draws no blob', (await blob()) === false);
  setCasterBudget(0); await passes();
  check('G3 a body the budget did not seat draws its blob', !casterCasting(av._casterId) && (await blob()) === true, { casting: casterCasting(av._casterId) });
  setCasterBudget(24); settings.set('tier', 'low'); await passes();
  check('G4 the low tier: bodies are not offered (shadows.groundCue blob), so the blob shows', settings.get('shadows.groundCue') === 'blob' && !casterCasting(av._casterId) && (await blob()) === true, { cue: settings.get('shadows.groundCue') });
  settings.set('shadows.groundCue', 'real'); await passes();
  const realAtLow = casterCasting(av._casterId) && (await blob()) === false;
  settings.set('tier', null); settings.set('shadows.groundCue', 'blob'); await passes();
  const blobAtMedium = !casterCasting(av._casterId) && (await blob()) === true;
  check('G5 a body-shadow choice the viewer pinned wins over the tier: real at low casts, blob at medium does not', realAtLow && blobAtMedium, { realAtLow, blobAtMedium });
  settings.set('shadows.groundCue', null); await passes();
  // G6 indoors: the sun dark (night), a casting point lamp right over the body, budget to spare. A body casts from the sun
  // and spots only, so the point lamp's reach seats nothing: no seat, and the cue stays
  { const { sun } = await import('../stubs/core-stub.mjs'); const sun0 = sun.intensity;
    requestLight('lamp:g6', { authored: true, intensity: 40, range: 8, shadows: true, pos: [0, 2.4, 0.5] });
    sun.intensity = 0; await passes();
    const seated = casterCasting(av._casterId), cue = await blob();
    sun.intensity = sun0; releaseOwner('lamp:g6'); requestLight('lamp:g6', { intensity: 0 }); releaseOwner('lamp:g6'); await passes();
    check('G6 indoors with the sun dark and only a point lamp casting: the body takes no seat (it casts from the sun and spots only) and keeps its ground cue', !seated && cue === true, { seated, cue }); }
  // G9 a shadowed spot beside the body, pointing straight down 3 m away: its cone never reaches the body, so the body takes
  // no seat on its account and keeps its ground cue (the reach test reads the cone, not the range alone; cold read F7)
  { const { sun } = await import('../stubs/core-stub.mjs'); const sun0 = sun.intensity;
    requestLight('spot:g9', { authored: true, intensity: 40, range: 8, shadows: true, pos: [3, 2.4, 0], q: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2], spot: { angle: 0.4, inner: 0.3 } });
    sun.intensity = 0; await passes();
    const seated = casterCasting(av._casterId), cue = await blob(), spotCasts = rigDebug().shadows?.wantsShadows?.find((w) => w.key === 'spot:g9')?.casting ?? null;
    sun.intensity = sun0; releaseOwner('spot:g9'); requestLight('spot:g9', { intensity: 0 }); releaseOwner('spot:g9'); await passes();
    requestLight('spot:g9b', { authored: true, intensity: 40, range: 8, shadows: true, pos: [0, 3, 0], q: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2], spot: { angle: 0.4, inner: 0.3 } });
    sun.intensity = 0; await passes(); const over = casterCasting(av._casterId);
    sun.intensity = sun0; releaseOwner('spot:g9b'); requestLight('spot:g9b', { intensity: 0 }); releaseOwner('spot:g9b'); await passes();
    check('G9 at night, a shadowed spot 3 m beside the body pointing away from it: the body takes no seat and keeps its ground cue; the same spot right over it seats it', spotCasts === true && !seated && cue === true && over === true, { spotCasts, seated, cue, over }); }
  // G10 a lamp-wearer is a body like any other to the world's point lamps (they leave bodies out: POINT_CASTER_MASK, Godot's
  // shadow_caster_mask), but its own lamp's map still holds it (a carried lantern throws its carrier's shadow)
  { const { castsInto } = await import('../../client/lib/render/casters.js');
    const { setDayness } = await import('../../client/lib/render/light-rig.js'); setDayness(0);   // night: the body's lamp is lit
    const lit = new Avatar('wearer10', glowingVrm(), {});
    requestLight('lamp:g10', { authored: true, intensity: 40, range: 8, shadows: true, pos: [0, 2.4, 0.5] }); await passes();
    const maskOf = (key) => rigDebug().shadows.places.find((x) => x.holder === key)?.casterMask ?? null;
    const own = lit._lamps[0]?.key;
    let body = null; lit.vrm.scene.traverse((o) => { if (o.isMesh && !body) body = o; });
    const world = maskOf('lamp:g10'), intoWorld = world !== null ? castsInto(body, world) : null;
    releaseOwner('lamp:g10'); requestLight('lamp:g10', { intensity: 0 }); releaseOwner('lamp:g10'); await passes();
    const mine = maskOf(own), intoOwn = mine !== null ? castsInto(body, mine) : null;
    lit.dispose(); setDayness(null); await passes();
    check('G10 a lamp-wearer\'s body is left out of a world point lamp\'s shadow and kept in its own lamp\'s', intoWorld === false && intoOwn === true, { intoWorld, intoOwn, world, mine }); }
  // G7 first person: your own body is hidden, so it takes no seat
  { await passes(); const before = casterCasting(av._casterId);
    av.root.visible = false; await passes(); const hidden = casterCasting(av._casterId);
    av.root.visible = true; await passes();
    check('G7 a body hidden (your own, in first person) gives up its seat; shown again it takes one back', before && !hidden && casterCasting(av._casterId), { before, hidden, after: casterCasting(av._casterId) }); }
  av.dispose();
  check('…and a disposed body leaves the budget', !casterDebug().casterList.some((c) => c.id.startsWith('body:walker')));
  // G8 a body that wears a lamp counts as shadowed only while one of its lamps casts: with lamp shadows shed (the
  // governor's last rung) or no place left for it, it keeps its ground cue (cold read F4, 12-08)
  { const { shedLampShadows } = await import('../../client/lib/render/light-rig.js');
    const lit = new Avatar('lampwearer', glowingVrm(), {}); await passes();
    const cueOf = async () => { lit.update(1 / 60, t); return lit.shadow.visible || lit.groundDecal.visible; };
    const { sun } = await import('../stubs/core-stub.mjs'), sun0 = sun.intensity;
    shedLampShadows(true); sun.intensity = 0; await passes(); const shedReal = lit.castsRealShadow(), shedCue = await cueOf();
    sun.intensity = sun0; await passes(); const dayReal = lit.castsRealShadow(), dayCue = await cueOf();
    shedLampShadows(false); await passes(); lit.dispose(); await passes();
    check('G8 at night, a lamp-wearing body whose lamp shadows are shed is not counted as shadowed, and keeps its ground cue', shedReal === false && shedCue === true, { shedReal, shedCue });
    check('G8b …but in daylight the sun still draws it (a wearer always casts into the sun\'s map), so it shows no blob as well', dayReal === true && dayCue === false, { dayReal, dayCue }); }
}

console.log('\nTHE GROUND CUE LIES ON WHAT IS UNDER IT -- Godot\'s Decal on three\'s DecalGeometry (groundecal.js); the flat sprite past the cap');
{ const { settings } = await import('../../client/lib/settings.js');
  const C = await import('../../client/lib/colliders.js');
  const { groundDecalStats, DECAL } = await import('../../client/lib/avatar/ground-decal.js');
  settings.set('shadows.groundCue', 'blob');
  const placed = [];
  const put = (id, geo, at, rot = [0, 0, 0], collide = 'box') => { const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial()); m.position.set(...at); m.rotation.set(...rot); m.updateMatrixWorld(true); C.fitCollider(id, m, { collide }); placed.push([id, m]); return m; };
  // the floor (a slab), a ramp (an exact collider, 20 degrees), and a 0.25 m step, all apart
  put('d:floor', new THREE.BoxGeometry(30, 0.1, 30), [0, -0.05, 0]);
  const ramp = put('d:ramp', new THREE.BoxGeometry(4, 0.05, 4), [10, 0.7, 0], [0, 0, 0.35], 'exact');
  put('d:step', new THREE.BoxGeometry(2, 0.25, 2), [-10, 0.125, 0]);
  const meshes = placed.map(([, m]) => m);
  const ray = new THREE.Raycaster();
  /** the highest surface under (x, z), from the placed meshes themselves (not the walker's query) */
  const surface = (x, z) => { ray.set(new THREE.Vector3(x, 50, z), new THREE.Vector3(0, -1, 0)); const h = ray.intersectObjects(meshes, false)[0]; return h ? h.point.y : -Infinity; };
  const vrm = () => { const scene = new THREE.Object3D(); const m = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1.7, 0.3), new THREE.MeshStandardMaterial()); m.name = 'body_main'; scene.add(m);
    return { scene, humanoid: { getNormalizedBoneNode: () => null }, springBoneManager: { joints: [], reset() {}, setInitState() {} }, expressionManager: null, update() {} }; };
  const at = (av, x, z) => { const y = Math.max(0, surface(x, z)); av.root.position.set(x, y, z); av.root.updateMatrixWorld(true); av.update(1 / 60, performance.now()); };
  // A projected decal is a volume clip, as Godot's is: it lands on every surface in its box, and the ones under the top
  // surface are hidden by it. So "it does not poke through" is: every decal vertex lies ON a placed surface (1 mm), and
  // none floats above the top surface (2 cm). The placed meshes' own triangles are the truth, not the walker's query.
  const tris = () => { const out = []; for (const m of meshes) { const g = m.geometry, p = g.attributes.position, ix = g.index; const n = ix ? ix.count : p.count;
    for (let k = 0; k < n; k += 3) { const v = [0, 1, 2].map((j) => new THREE.Vector3().fromBufferAttribute(p, ix ? ix.getX(k + j) : k + j).applyMatrix4(m.matrixWorld)); out.push(new THREE.Triangle(...v)); } } return out; };
  const _q = new THREE.Vector3();
  const lies = (av) => { const p = av.groundDecal.geometry.attributes.position; if (!p) return { n: 0, off: 0, above: 0 }; const T = tris(); let off = 0, above = 0;
    for (let i = 0; i < p.count; i++) { const v = new THREE.Vector3().fromBufferAttribute(p, i);
      let d = Infinity; for (const t of T) { t.closestPointToPoint(v, _q); d = Math.min(d, _q.distanceTo(v)); }
      if (d > 0.001) off++; if (v.y > surface(v.x, v.z) + 0.02) above++; }
    return { n: p.count, off, above }; };
  const av = new Avatar('decal', vrm(), {});
  at(av, 10, 0.1);   // halfway up the ramp
  const r1 = lies(av);
  let onRamp = 0; { const p1 = av.groundDecal.geometry.attributes.position; for (let i = 0; i < (p1?.count ?? 0); i++) if (p1.getY(i) > 0.3) onRamp++; }
  check('D1 on a ramp: the cue is the decal, it reaches the ramp\'s top, and every part lies on a surface: none off it, none floating', av.groundDecal.visible && !av.shadow.visible && onRamp > 0 && r1.off === 0 && r1.above === 0, { ...r1, onRamp });
  at(av, -9.15, 0.2);   // on the floor, 15 cm from the step's riser: the decal spans the edge
  const r2 = lies(av), p2 = av.groundDecal.geometry.attributes.position;
  let onStep = 0; for (let i = 0; i < (p2?.count ?? 0); i++) if (p2.getX(i) < -9 && Math.abs(p2.getY(i) - 0.25) < 0.005) onStep++;
  check('D2 at a stair edge: the decal reaches the step\'s top as well as the floor, and every part lies on a surface: none off it, none floating', av.groundDecal.visible && r2.off === 0 && r2.above === 0 && onStep > 0, { ...r2, onStep });
  { const was = av.groundDecal.visible; av.setBodyHidden(true); const atOnce = av.groundDecal.visible; av.update(1 / 60, performance.now()); const after = av.groundDecal.visible; av.setBodyHidden(false);
    check('D10 a body the distance guard hides takes its ground decal with it, at once and over updates, and brings it back', was && !atOnce && !after && av.groundDecal.visible, { was, atOnce, after, back: av.groundDecal.visible }); }
  // D4: the patch is reused while the body stays on it; the projection follows through its uniform
  { const b0 = groundDecalStats().builds;
    av.root.position.x += 0.1; av.update(1 / 60, performance.now());
    const b1 = groundDecalStats().builds, atX = av.groundDecal.material.userData.decal.at.value.x;
    av.root.position.x += 0.5; av.update(1 / 60, performance.now());
    const b2 = groundDecalStats().builds;
    check(`D4 a 10 cm step reuses the patch (no rebuild; the projection moves with the body), leaving the patch (${DECAL.slack} m across) rebuilds once`, b1 === b0 && Math.abs(atX - (av.root.position.x - 0.5)) < 1e-6 && b2 === b0 + 1, { b0, b1, b2, atX }); }
  // D6: a jump in place: the box stays on the ground (the projection shrinks through its uniform), no rebuild
  { const j0 = groundDecalStats().builds, x0 = av.root.position.x, y0 = av.root.position.y;
    for (let i = 1; i <= 30; i++) { av.root.position.y = y0 + 1.5 * Math.sin(Math.PI * i / 30); av.update(1 / 60, performance.now()); }
    av.root.position.y = y0; av.update(1 / 60, performance.now());
    check('D6 a 1.5 m jump in place, 30 frames: no patch rebuild', groundDecalStats().builds === j0 && av.root.position.x === x0, { rebuilds: groundDecalStats().builds - j0 }); }
  // D7: a rebuild frees the patch it replaces
  { const old = av.groundDecal.geometry; let freed = 0; const f = old.dispose.bind(old); old.dispose = () => { freed++; f(); };
    av.root.position.x += 0.6; av.update(1 / 60, performance.now());
    check('D7 a rebuilt patch frees the one it replaces', av.groundDecal.geometry !== old && freed === 1, { freed }); av.root.position.x -= 0.6; av.update(1 / 60, performance.now()); }
  // D9: culled offscreen by the patch's own sphere
  check('D9 the decal stays frustum-culled, and its patch has a bounding sphere', av.groundDecal.frustumCulled === true && !!av.groundDecal.geometry.boundingSphere && av.groundDecal.geometry.boundingSphere.radius > 0, { culled: av.groundDecal.frustumCulled, r: av.groundDecal.geometry.boundingSphere?.radius });
  // D5: the receivers change under a body that stands still (a crate is placed at its feet): within 20 updates, rebuilt
  { const bb = groundDecalStats().builds;
    put('d:crate', new THREE.BoxGeometry(0.4, 0.15, 0.4), [av.root.position.x + 0.35, 0.075, av.root.position.z]);
    for (let i = 0; i < 21; i++) av.update(1 / 60, performance.now());
    const n = (yy) => { const p = av.groundDecal.geometry.attributes.position; let k = 0; for (let i = 0; i < (p?.count ?? 0); i++) if (Math.abs(p.getY(i) - yy) < 0.005) k++; return k; };
    const onCrate = n(0.15);
    check('D5 a crate placed at a still body\'s feet: within 20 updates the decal is rebuilt onto it', groundDecalStats().builds > bb && onCrate > 0, { builds: groundDecalStats().builds - bb, onCrate });
    // D12 the crate is lifted 10 cm (an editor drag, a platform): same receivers, moved; the patch follows within 20 updates
    const crate = placed.find(([id]) => id === 'd:crate')[1]; crate.position.y += 0.1; crate.updateMatrixWorld(true);
    for (let i = 0; i < 21; i++) av.update(1 / 60, performance.now());
    check('D12 the crate under a still body is lifted 10 cm: within 20 updates the patch is on its new top, none on the old', n(0.25) > 0 && n(0.15) === 0, { newTop: n(0.25), oldTop: n(0.15) }); }
  // D15 the inspector's highlight (select-outline.js) is not a surface: selecting what
  // a body stands on changes nothing (once a copy of the mesh, it doubled the patch: a shadow twice as dark, and the cap reached early)
  { const { syncSelectOutline, clearSelectOutline, selectOutlineDebug } = await import('../../client/lib/edit/select-outline.js');
    const still = () => { for (let i = 0; i < 21; i++) av.update(1 / 60, performance.now()); return av.groundDecal.geometry.attributes.position?.count ?? 0; };
    const room = new THREE.Group(); room.add(placed[0][1], placed.find(([id]) => id === 'd:crate')[1]);   // it marks only what is in a scene
    const before = still(), b0 = groundDecalStats().builds;
    syncSelectOutline(['d:floor', 'd:crate'], new Map(placed)); const drawn = selectOutlineDebug().drawn.size, during = still(), builds = groundDecalStats().builds - b0;
    clearSelectOutline(); still();
    check('D15 inspecting the thing a body stands on leaves its ground patch as it was: same vertices, no rebuild', drawn === 2 && before > 0 && during === before && builds === 0, { drawn, before, during, builds }); }
  // D10 a table top 0.74 m up, its edge 0.3 m from the body: outside the box (DECAL.up above the ground), nothing on it or under it
  { put('d:table', new THREE.BoxGeometry(1.2, 0.04, 0.8), [-12 + 0.3 + 0.6, 0.74, 8]);
    at(av, -12, 8); const p = av.groundDecal.geometry.attributes.position; let top = 0, under = 0;
    for (let i = 0; i < (p?.count ?? 0); i++) { if (Math.abs(p.getY(i) - 0.76) < 0.005) top++; if (Math.abs(p.getY(i) - 0.72) < 0.005) under++; }
    check(`D10 a table top beside a body (0.74 m up, beyond the box's ${DECAL.up} m): no decal on its top or underside`, (p?.count ?? 0) > 0 && top === 0 && under === 0, { n: p?.count, top, under }); }
  // D11 a wall 0.25 m beside the body: its face points sideways, so normal fade 0.5 gives it nothing
  { put('d:wall', new THREE.BoxGeometry(0.2, 3, 4), [-6 - 0.25 - 0.1, 1.5, 8]);
    at(av, -6, 8); const p = av.groundDecal.geometry.attributes.position; let wall = 0;
    for (let i = 0; i < (p?.count ?? 0); i++) if (Math.abs(p.getX(i) - (-6.25)) < 0.005 && p.getY(i) > 0.02) wall++;
    check('D11 a wall beside a body: no decal up its face (normal fade 0.5: a surface not facing up gets none)', (p?.count ?? 0) > 0 && wall === 0, { n: p?.count, wall }); }
  // D8 the per-frame rebuild budget: five bodies needing a patch in the same frame
  { const many = [0, 1, 2, 3, 4].map((i) => { const b = new Avatar(`crowd${i}`, vrm(), {}); b.root.position.set(40 + 3 * i, 0, 0); return b; });
    const f0 = groundDecalStats().builds, frame = performance.now() + 1e6;
    for (const b of many) b.update(1 / 60, frame);
    const first = groundDecalStats().builds - f0;
    for (const b of many) b.update(1 / 60, frame + 16);
    const second = groundDecalStats().builds - f0;
    for (const b of many) b.dispose();
    check(`D8 five bodies needing a patch in one frame: ${DECAL.rebuildsPerFrame} build, the rest the next frame`, first === DECAL.rebuildsPerFrame && second === 5, { first, second }); }
  // D13 terrain, read from its height grid: the patch lies on the terrain's own surface; a 200x200 field builds fast
  { const T = await import('../../client/lib/terrain.js');
    const hAt = (x, z) => 0.6 * Math.sin(x * 0.3) * Math.cos(z * 0.25);
    const mk = (size, n) => { const g = new THREE.PlaneGeometry(size, size, n, n).rotateX(-Math.PI / 2); const p = g.attributes.position; for (let i = 0; i < p.count; i++) p.setY(i, hAt(p.getX(i), p.getZ(i))); g.computeVertexNormals(); const m = new THREE.Mesh(g); m.position.set(0, 0, 60); m.updateMatrixWorld(true); return m; };
    const field = mk(200, 200);
    T.setTerrain({ mesh: field, heightAt: (x, z) => hAt(x, z - 60) });
    const tb = performance.now(); at(av, 3, 61); const ms = performance.now() - tb;
    const p = av.groundDecal.geometry.attributes.position; let off = 0;
    for (let i = 0; i < (p?.count ?? 0); i++) { const x = p.getX(i), z = p.getZ(i); if (Math.abs(p.getY(i) - hAt(x, z - 60)) > 0.02) off++; }
    T.setTerrain(null);
    check('D13 on terrain: the patch comes from the height grid and lies on its surface (2 cm, bilinear vs triangles), and a 200x200 field builds in under 25 ms', av.groundDecal.visible && (p?.count ?? 0) > 0 && off === 0 && ms < 25, { n: p?.count, off, ms: +ms.toFixed(1) }); }
  // D3: the cap. A finely cut floor, many more triangles inside the box than the cap: the flat sprite, counted
  const dense = put('d:dense', new THREE.PlaneGeometry(4, 4, 120, 120).rotateX(-Math.PI / 2), [0, 0.02, 20]);
  const f0 = groundDecalStats().fallbacks;
  at(av, 0, 20);
  check(`D3 past ${DECAL.triCap} triangles in the box: the flat sprite shows instead of the decal, and the fallback is counted`, !av.groundDecal.visible && av.shadow.visible && groundDecalStats().fallbacks === f0 + 1, { stats: groundDecalStats() });
  void dense; av.dispose();
  for (const [id] of placed) C.removeCollider(id);
  settings.set('shadows.groundCue', null);
}

console.log('\nTHE DEFAULT GROUND IS A PLANE -- the decal on a world with no terrain (cold read F5, 12-08)');
// A PLACED DECAL'S PATCH (render/decal-patch.js; the `decal` component), the same idea for a box at any angle
{ const { clipInto, patchGeometry } = await import('../../client/lib/render/decal-patch.js');
  const half = new THREE.Vector3(0.5, 0.4, 0.5), I = new THREE.Matrix4(), cut = (g, m = I) => { const out = []; return { fits: clipInto(out, g, m, half), out }; };
  const tri = (o) => { let a = 0; for (let i = 0; i < o.length; i += 18) { const [p, q, r] = [0, 6, 12].map((k) => new THREE.Vector3(o[i + k], o[i + k + 1], o[i + k + 2])); a += q.sub(p).cross(r.sub(p)).length() / 2; } return a; };
  // a drum lying on its side under the box: only its upper face, no wider than the box, its own round normals kept
  const drum = new THREE.CylinderGeometry(0.6, 0.6, 3, 48).rotateZ(Math.PI / 2).translate(0, -0.6, 0), round = cut(drum), ys = [], off = [];
  for (let i = 0; i < round.out.length; i += 6) { const [x, y, z, nx, ny, nz] = round.out.slice(i, i + 6); ys.push(ny); off.push(Math.max(Math.abs(x) - 0.5, Math.abs(y) - 0.4, Math.abs(z) - 0.5, Math.abs(Math.hypot(ny, nz) - 1), Math.abs(nz - z / 0.6))); }
  check('DP1 a decal over a drum lies on its upper side alone, cut to the box, with the drum\'s own normals', round.fits && round.out.length > 0 && Math.min(...ys) > 0 && Math.max(...off) < 0.01, `${round.out.length / 18} triangles; ${Math.max(...off).toFixed(4)} off`);
  // a floor much bigger than the box, plain and mirrored (a thing with a negative scale): exactly the box's square metre, facing up
  const floor = new THREE.PlaneGeometry(40, 40).rotateX(-Math.PI / 2), flat = cut(floor), mirrored = cut(floor, new THREE.Matrix4().makeScale(-1, 1, 1)), under = cut(new THREE.PlaneGeometry(4, 4).rotateX(Math.PI / 2));
  check('DP2 a big floor gives the box\'s own square, mirrored too, and a ceiling seen from above gives nothing', Math.abs(tri(flat.out) - 1) < 1e-6 && Math.abs(tri(mirrored.out) - 1) < 1e-6 && under.out.length === 0, `${tri(flat.out)}, ${tri(mirrored.out)}, ${under.out.length}`);
  // the picture: its right along +X, its top toward -Z (Godot's Decal)
  const g = patchGeometry(flat.out, half, I), P = g.attributes.position, U = g.attributes.uv; let worst = 0; for (let i = 0; i < P.count; i++) worst = Math.max(worst, Math.abs(U.getX(i) - (P.getX(i) + 0.5)), Math.abs(U.getY(i) - (0.5 - P.getZ(i))));
  check('DP3 the picture lies with its right along +X and its top toward -Z, edge to edge', worst < 1e-6, worst);
}
{ const { buildGroundPatch, groundDecalStats } = await import('../../client/lib/avatar/ground-decal.js');
  // core.js's default ground: a 96-wedge disc out to 120 m and a ring to 260 m, drawn round the eye by its vertex shader,
  // so on the CPU it stands at the origin; it is marked as the endless plane it draws
  const disc = new THREE.Mesh(new THREE.CircleGeometry(120, 96).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial());
  const ring = new THREE.Mesh(new THREE.RingGeometry(120, 260, 96, 1).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial());
  disc.add(ring); disc.userData.flatGround = true; disc.updateMatrixWorld(true);
  const t0 = performance.now(); const near = buildGroundPatch(3, 0, 2, 0.5, [disc, ring]); const ms = performance.now() - t0;
  const far = buildGroundPatch(300, 0, 300, 0.5, [disc, ring]);
  check('D14 on the default ground a decal lands 300 m from the origin too (the ground is drawn everywhere), and the first build reads no triangle index of the disc (2 triangles, well under 50 ms)',
    (far?.attributes?.position?.count ?? 0) > 0 && (near?.attributes?.position?.count ?? 0) > 0 && groundDecalStats().trianglesLast <= 4 && ms < 50,
    { far: far?.attributes?.position?.count ?? 0, near: near?.attributes?.position?.count ?? 0, tris: groundDecalStats().trianglesLast, ms: +ms.toFixed(1) }); }

S.done();
