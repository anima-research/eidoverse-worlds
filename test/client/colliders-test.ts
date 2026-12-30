// colliders — the physical reading of placed geometry, tested headless.
//
//   bun test/client/colliders-test.ts
//
// resolveColliders must read box.min.y: without it every box is an infinite
// column down to the world floor (a mezzanine slab at y 2.4-2.7 shoves a
// walker sideways at GROUND level, a tabletop ejects what lies beneath it),
// and only the `pillar` rule (a box over 2.4m tall collapses to a slim centre
// column) lets anything pass underneath.
//
// The routine is shared between the walking controller (a capsule on its
// feet) and the ragdoll (one 3cm bead per joint), so most of what is tested
// here is that the vertical numbers follow the BODY and are not constants
// tuned for a standing human.

import { plugin } from 'bun';
import { stubResolve } from '../harness/stub.ts';
import { fileURLToPath } from 'node:url';
const STUB = fileURLToPath(new URL('../stubs/core-stub.mjs', import.meta.url));
plugin({ name: 'core-stub', setup(b) { stubResolve(b, /^(\.\.?\/)+core\.js$/, () => ({ path: STUB })); } });

const { THREE } = await import('../stubs/core-stub.mjs');
const { mergeGeometries } = await import(
  '../../client/node_modules/three/examples/jsm/utils/BufferGeometryUtils.js');
const C: any = await import('../../client/lib/colliders.js');

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = '') => {
  if (ok) { pass++; console.log(`  \x1b[32m✓\x1b[0m ${name}`); }
  else { fail++; console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ''}`); }
};

const flat = () => 0;
const AVATAR = 1.9;      // a body on its feet (resolveColliders' own default is MOVER.body.height, 1.7)
const BEAD = 0.03;       // one ragdoll joint

/** A box prop whose LOCAL box spans y in [y0, y0+h] — i.e. `y0` is how far
 *  off its own origin the geometry starts, which is what a mezzanine, a
 *  tabletop or a wall shelf all look like. */
function prop(id: string, { w = 1, h = 1, d = 1, y0 = 0, at = [0, 0, 0], collide = 'box' } = {}) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(0, y0 + h / 2, 0);
  const m = new THREE.Mesh(g, undefined);
  // fitCollider reads the box "with obj still at identity" — it stores LOCAL
  // extents and adds obj.position at query time. Fitting after a move bakes
  // the position in twice and the entity silently stops colliding.
  m.updateMatrixWorld(true);
  C.fitCollider(id, m, { collide });
  m.position.set(at[0], at[1], at[2]);
  m.updateMatrixWorld(true);
  C.reindexCollider(id);
  return m;
}

/** A forced-exact (BVH) entity: a floor slab with a 0.4m ledge on one side.
 *  Exact colliders, declared structure floors and heightfield cells take the
 *  step-up allowance (a fitted box takes a smaller one); this exercises the step-up on the exact one. */
function twoLevel(id: string) {
  const floor = new THREE.BoxGeometry(8, 0.1, 8); floor.translate(0, -0.05, 0);
  const ledge = new THREE.BoxGeometry(3, 0.4, 8); ledge.translate(2.5, 0.2, 0);
  const m = new THREE.Mesh(mergeGeometries([floor, ledge], false), undefined);
  m.updateMatrixWorld(true);
  C.fitCollider(id, m, { collide: 'exact' });
  return m;
}
function at(x: number, y: number, z: number, r = 0.32, tall = AVATAR) {
  const p = new THREE.Vector3(x, y, z);
  const ground = C.resolveColliders(p, flat, r, tall);
  return { push: Math.hypot(p.x - x, p.z - z), ground, blocked: C.lastBlockedTop() };
}

console.log('colliders, headless:\n');

console.log('a crate on the floor (1m cube):');
{
  C.clearColliders(); prop('crate');
  check('walking into its side is pushed out', at(0.4, 0, 0).push > 0.1);
  check('standing on its top gets the top as ground', Math.abs(at(0, 1.0, 0).ground - 1) < 1e-6);
  check('...and the side push offers it as a mantle target',
    Math.abs((at(0.4, 0, 0).blocked ?? -1) - 1) < 1e-6);
  check('well clear of it is untouched', at(3, 0, 0).push === 0);
}

console.log('\nbeing UNDERNEATH things:');
{
  C.clearColliders(); prop('mezzanine', { w: 4, h: 0.3, d: 4, y0: 2.4 });
  check('an avatar walks under a mezzanine slab', at(0, 0, 0).push === 0,
    `pushed ${at(0, 0, 0).push.toFixed(2)}m`);
  check('...and still stands on top of it', Math.abs(at(0, 2.7, 0).ground - 2.7) < 1e-6);
  // it is the BODY's height that decides, not the foot position: the same
  // waist-high counter blocks a walking avatar and passes a ragdoll joint
  C.clearColliders(); prop('counter', { w: 3, h: 0.2, d: 3, y0: 1.0 });
  check('...but a waist-high counter still blocks a walking avatar',
    at(0, 0, 0).push > 0.1);
  check('...and the same counter passes a ragdoll joint on the floor',
    at(0, 0.03, 0, BEAD, BEAD).push === 0);

  C.clearColliders(); prop('tabletop', { w: 1.6, h: 0.1, d: 1.6, y0: 0.7 });
  check('a ragdoll joint rests under a tabletop', at(0, 0.03, 0, BEAD, BEAD).push === 0,
    `pushed ${at(0, 0.03, 0, BEAD, BEAD).push.toFixed(2)}m`);
  check('...and a joint ON the tabletop still finds it',
    Math.abs(at(0, 0.83, 0, BEAD, BEAD).ground - 0.8) < 1e-6);
  check('...while a standing avatar still collides with it',
    at(0, 0, 0).push > 0.1);

  C.clearColliders(); prop('shelf', { w: 2, h: 0.3, d: 0.4, y0: 2.2 });
  check('a wall shelf above head height does not block a corridor',
    at(0, 0, 0).push === 0);

  // Grazing the underside is the nastier half of the same bug: the box push
  // always exits through the nearest SIDE face, so overlapping a ceiling by a
  // centimetre threw you clear of the whole slab.
  C.clearColliders(); prop('ceiling', { w: 6, h: 0.2, d: 6, y0: 1.9 });
  check('brushing the underside of a ceiling does not fling you sideways',
    at(0, 0, 0, 0.32, 1.91).push < 0.05,
    `pushed ${at(0, 0, 0, 0.32, 1.91).push.toFixed(2)}m`);
  check('...but at the rim, where sideways IS the short way out, it pushes',
    at(3.25, 1.95, 0, 0.32, 0.1).push > 0.02);
}

console.log('\nthe vertical numbers follow the body:');
{
  // The step-up applies to exact colliders, structure floors and heightfield cells
  // (a fitted box's is 0.3 m; the mantle system handles taller ones). An avatar walking at the foot of a 0.4m interior
  // ledge is lifted onto it; a ragdoll joint lying at the same spot must not
  // be — an avatar's step-up applied to a wrist teleports it onto the furniture.
  C.clearColliders(); twoLevel('room');
  check('an avatar at the foot of a 0.4m interior ledge steps up',
    at(2.5, 0, 0).ground > 0.3, `ground ${at(2.5, 0, 0).ground.toFixed(2)}`);
  const bead = at(2.5, 0.03, 0, BEAD, BEAD);
  check('a ragdoll joint at the same spot is NOT levitated onto it',
    bead.ground < 0.05, `ground ${bead.ground.toFixed(2)}`);

  C.clearColliders(); prop('crate');
  check('a ragdoll joint never claims a mantle target',
    at(0.4, 0.03, 0, BEAD, BEAD).blocked === null);
  check('...but an avatar still does', at(0.4, 0, 0).blocked !== null);
}

console.log('\na low box is a step, not a wall (a 10 cm floor could not be walked onto from outside, 12-23):');
{
  C.clearColliders(); prop('floor', { w: 6, h: 0.1, d: 6 });
  const edge = at(3.1, 0, 0), on = at(2.9, 0, 0);
  check('its rim does not push you back, and past it you stand on its top', edge.push === 0 && on.push === 0 && Math.abs(on.ground - 0.1) < 1e-6, `rim ${edge.push.toFixed(2)}, in ${on.push.toFixed(2)}, ground ${on.ground}`);
  check('a ragdoll joint lying against it is still pushed out', at(3.02, 0, 0, 0.05, 0.05).push > 0);
  C.clearColliders(); prop('chair', { w: 0.6, h: 0.45, d: 0.6 });
  check('a chair-high box is still a wall you climb', at(0.4, 0, 0).push > 0.1 && at(0.4, 0, 0).blocked !== null);
}

console.log('\nthings too tall to be boxes (the pillar rule):');
{
  // forced to 'box' so it becomes a pillar: at room scale (6×5×6 m) decide()
  // would otherwise make it exact (size decides: shared/support-class.js).
  C.clearColliders(); prop('tree', { w: 6, h: 5, d: 6, y0: 0, collide: 'box' });
  check('you walk under a canopy', at(3, 0, 0).push === 0);
  check('you do not walk through the trunk', at(0.1, 0, 0).push > 0);
  check('a trunk is not a mantle target', at(0.1, 0, 0).blocked === null);
}

console.log('\nregression guards — the walking avatar must not have changed:');
{
  // A 1.9m body's side pushes, pinned: 0.42 = r 0.32 + half-width 0.5 − 0.4 in.
  // Its derived heights: step 0.89 (MOVER.body.step × 1.9/1.7), probe 0.95,
  // span ~0.5.
  C.clearColliders();
  prop('a', { w: 1, h: 1, d: 1, at: [0, 0, 0] });
  prop('b', { w: 1, h: 0.5, d: 1, at: [3, 0, 0] });
  const rows = [at(0.4, 0, 0), at(0, 1, 0), at(3.4, 0, 0), at(3, 0.5, 0), at(8, 0, 0)];
  check('a 1.9 m avatar (tall passed explicitly) still gets its pinned pushes', rows.every((r, i) =>
    Math.abs(r.push - [0.42, 0, 0.42, 0, 0][i]) < 0.005), rows.map((r) => r.push.toFixed(2)).join(' '));
  check('a box on the floor still has no gap to slip under',
    at(0.4, 0, 0, 0.32, 0.05).push > 0.1);
}

console.log('\none step height (shared/mover.js MOVER.body.step), whatever a thing collides as:');
{
  const { MOVER } = await import('../../shared/mover.js');
  // walk a body 2.6 cm a frame at a 2 m block, its height under it as it goes; → where it got to and how high it stands
  const walkAt = (h: number, collide: string) => { C.clearColliders(); const m = new THREE.Mesh(new THREE.BoxGeometry(2, h, 2)); m.geometry.translate(0, h / 2, 0); m.updateMatrixWorld(true); C.fitCollider('block', m, { collide });
    const p = new THREE.Vector3(-2, 0, 0.3); for (let i = 0; i < 80; i++) { p.x += 0.026; p.y = C.resolveColliders(p, () => 0, MOVER.body.radius, MOVER.body.height, true); } return p; };
  const got = ['box', 'exact'].flatMap((c) => [0.2, 0.35, 0.4, 0.42, 0.45, 0.5, 0.79, 1.2].map((h) => { const p = walkAt(h, c); return { c, h, on: Math.abs(p.y - h) < 1e-4 && p.x > 0, stopped: p.y === 0 && p.x < -1.09 }; }));
  check('a ledge up to 0.4 m is stepped onto and any higher one stops the body, as a box and as a mesh alike', got.every((g) => (g.h <= 0.4 ? g.on : g.stopped)), JSON.stringify(got.filter((g) => (g.h <= 0.4 ? !g.on : !g.stopped))));
  const through = ['box', 'exact'].flatMap((c) => Array.from({ length: 61 }, (_, i) => 0.38 + i * 0.0005).filter((h) => { const p = walkAt(h, c); return p.y < 0.01 && p.x > -1.09; }).map((h) => `${c} ${h.toFixed(4)}`));
  check('no height is too high to step onto and too low to stop you', !through.length, through.join());
  C.clearColliders();
}

console.log('\nfloor-shaped things with lying tops (the blanket rule, issue #11):');
{
  // The smallest mesh that reproduces the bug: a 3×3m blanket, 4cm thick,
  // three 0.5m cushions on it. NO collide override anywhere in this block —
  // the auto rule is the thing under test.
  //
  // The cloth is TESSELLATED (12×12) on purpose. The lie probe buckets
  // vertices, so it can only see surface a vertex lands on — a corner-only
  // BoxGeometry cloth is invisible between its corners and the probe reads
  // the cushion corners as the whole story. Real triggers for this rule are
  // generated meshes at 10k–150k tris, which cover every cell many times
  // over; the sparse case is pinned separately below as the fail-safe it is.
  const blanket = (id: string, seg = 12) => {
    const cloth = new THREE.BoxGeometry(3, 0.04, 3, seg, 1, seg); cloth.translate(0, 0.02, 0);
    const parts = [cloth];
    for (const [px, pz] of [[-0.9, -0.9], [0.9, -0.6], [0.2, 1.0]]) {
      const p = new THREE.BoxGeometry(0.7, 0.5, 0.7); p.translate(px, 0.29, pz);
      parts.push(p);
    }
    const m = new THREE.Mesh(mergeGeometries(parts, false), undefined);
    m.updateMatrixWorld(true);
    C.fitCollider(id, m, {});
    return m;
  };
  C.clearColliders(); blanket('blanket');
  check('a blanket with cushions auto-classifies exact', !!C.colliders.get('blanket').exact);
  // issue #11's three acceptance observables, in order:
  const rim = at(1.6, 0, 0);
  check('1: no shove at the rim — you step onto the cloth', rim.push < 0.05,
    `pushed ${rim.push.toFixed(2)}m`);
  check('2: no phantom mantle target at cushion height', rim.blocked === null);
  check('3a: ground on bare cloth is the cloth', Math.abs(at(-1.2, 0.04, 0.9).ground - 0.04) < 0.02,
    `ground ${at(-1.2, 0.04, 0.9).ground.toFixed(2)}`);
  check('3b: ground on a cushion is the cushion', Math.abs(at(0.2, 0.54, 1.0).ground - 0.54) < 0.02,
    `ground ${at(0.2, 0.54, 1.0).ground.toFixed(2)}`);
  check('...and a cushion half a metre over the cloth is climbed onto, not stepped',
    Math.abs(at(0.2, 0.04, 1.0).ground - 0.04) < 0.02 && at(0.2, 0.14, 1.0).ground > 0.52);

  // the gates hold — each of these is one clause away from being a blanket
  const auto = (id: string, w: number, h: number, d: number, bumpH = 0) => {
    const base = new THREE.BoxGeometry(w, h, d); base.translate(0, h / 2, 0);
    const parts = [base];
    if (bumpH) { const b = new THREE.BoxGeometry(w * 0.5, bumpH, d * 0.5); b.translate(0, h + bumpH / 2, 0); parts.push(b); }
    const m = new THREE.Mesh(mergeGeometries(parts, false), undefined);
    m.updateMatrixWorld(true);
    C.fitCollider(id, m, {});
    return C.colliders.get(id);
  };
  C.clearColliders();
  check('a 1m crate stays a box (footprint gate)', !auto('crate2', 1, 1, 1).exact);
  C.clearColliders();
  check('an honest flat slab stays a box (lie gate)', !auto('slab', 3, 0.3, 3).exact);
  C.clearColliders();
  check('a car-height hump stays a box (height gate)', !auto('car', 3, 0.9, 2.5, 0.36).exact);
  C.clearColliders();
  // The probe's known blind spot, pinned as DELIBERATE: a corner-only
  // low-poly mesh gives the probe nothing to see between its corners, so it
  // under- or mis-reads the lie and the object keeps today's box. Wrong in
  // the safe direction — sparse authored props stay exactly as they are;
  // only dense (generated) meshes can earn the flip.
  blanket('sparse', 1);
  check('a corner-only low-poly blanket keeps the status quo (box)',
    !C.colliders.get('sparse').exact);
  C.clearColliders();
  // the override still outranks the rule, both ways
  const m = blanket('forced');
  C.removeCollider('forced');
  C.fitCollider('forced', m, { collide: 'box' });
  check('collide:"box" still wins over the blanket rule', !C.colliders.get('forced').exact);
}

// ---- a thing a tumbling engine laid down (review of b398d7e3 #1) ----
// Every reader here works root-local with a yaw. A 1×2×0.5 slab lying on its side (90° about z) is 2 m long in -x and
// 1 m tall; read through rotation.y alone it was still a 2 m-tall column at its origin: an invisible wall beside it and
// no floor where it really is. A box yawed 180° by quaternion reads back from three's Euler as x = z = π, rotation.y 0.
console.log('\ntumbled and quaternion-yawed things:');
{
  const lay = (id: string, q: number[], at: number[], tx = 0) => { const g = new THREE.BoxGeometry(1, 2, 0.5); g.translate(tx, 1, 0);
    const m = new THREE.Mesh(g, undefined); m.updateMatrixWorld(true); C.fitCollider(id, m, { collide: 'box' });
    m.quaternion.set(q[0], q[1], q[2], q[3]); m.position.set(at[0], at[1], at[2]); m.updateMatrixWorld(true); C.reindexCollider(id); return m; };
  const s2 = Math.SQRT1_2;
  lay('side', [0, 0, s2, s2], [20, 0.5, 0]);       // local +y → world -x: x in [18, 20], y in [0, 1], z in [-0.25, 0.25]
  const on = at(19, 1.0, 0);
  check('lying on its side: its true top is floor (y 1)', Math.abs(on.ground - 1) < 1e-6 && on.push < 1e-9, JSON.stringify(on));
  const beside = at(20.6, 0, 0);
  check('…and beside its origin, where it no longer stands, is open floor', beside.push < 1e-9 && beside.ground === 0, JSON.stringify(beside));
  const under = C.surfaceUnder(18.5, 0, flat);
  check('…a thing dropped over it lands on that top', under.onto === 'side' && Math.abs(under.y - 1) < 1e-6, JSON.stringify(under));
  const c = C.entityWorldCenter('side');
  check('…and its world centre is where the slab is', c && Math.abs(c.x - 19) < 1e-6 && Math.abs(c.y - 0.5) < 1e-6, JSON.stringify(c));
  lay('flip', [0, 1, 0, 0], [40, 0, 0], 0.5 + 0.25);   // geometry x in [0.25, 1.25]; yawed 180°: world x in [38.75, 39.75]
  const f1 = at(39.25, 2.0, 0);
  check('yawed 180° by quaternion: its top is floor where it really is', Math.abs(f1.ground - 2) < 1e-6, JSON.stringify(f1));
  const f2 = at(40.75, 0, 0);
  check('…and its mirror image (where rotation.y alone puts it) is open floor', f2.push < 1e-9 && f2.ground === 0, JSON.stringify(f2));
}

// ---- review r4 of 0b74548f: the camera ray, a refit, the index, a fallen post ----
console.log('\nthe camera ray, a refit, the spatial index, a fallen post:');
{
  const s2 = Math.SQRT1_2;
  const box = (id: string, w: number, h: number, d: number, q: number[], at: number[]) => { const g = new THREE.BoxGeometry(w, h, d); g.translate(0, h / 2, 0);
    const m = new THREE.Mesh(g, undefined); m.updateMatrixWorld(true); C.fitCollider(id, m, { collide: 'box' });
    m.quaternion.set(q[0], q[1], q[2], q[3]); m.position.set(at[0], at[1], at[2]); m.updateMatrixWorld(true); C.reindexCollider(id); return m; };
  // the third-person camera casts this every frame
  box('rayc', 1, 1, 1, [0, 0, 0, 1], [60, 0, 3]);
  let hit: any; try { hit = C.raySegment(new THREE.Vector3(60, 0.5, 0), new THREE.Vector3(0, 0, 1), 10); } catch (e) { hit = String(e); }
  check('the camera ray stops at a crate (2.5 m away), and never throws', typeof hit === 'number' && Math.abs(hit - 2.5) < 1e-6, String(hit));
  box('rayl', 1, 2, 0.5, [0, 0, s2, s2], [70, 0.5, 3]);   // lying: x 68..70, y 0..1 at z 2.75..3.25
  let hl: any; try { hl = C.raySegment(new THREE.Vector3(69, 0.5, 0), new THREE.Vector3(0, 0, 1), 10); } catch (e) { hl = String(e); }
  check('…and at a slab lying on its side, where it lies', typeof hl === 'number' && Math.abs(hl - 2.75) < 1e-6, String(hl));
  // a refit changes exactness in place; a thing yawed past 90° (x = z = π in three's Euler) must not keep the old answer
  const parts: any[] = []; const add = (w: number, h: number, d: number, x: number, y: number, z: number) => { const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); parts.push(g); };
  add(0.5, 0.01, 0.5, 0, 0.005, 0); add(0.01, 0.3, 0.5, -0.25, 0.15, 0); add(0.01, 0.3, 0.5, 0.25, 0.15, 0); add(0.5, 0.3, 0.01, 0, 0.15, -0.25);
  const house = new THREE.Mesh(mergeGeometries(parts, false), undefined); house.updateMatrixWorld(true); C.fitCollider('house', house, {});
  house.quaternion.set(0, 1, 0, 0); house.position.set(100, 0, 0); house.updateMatrixWorld(true); C.reindexCollider('house');
  const he = C.colliders.get('house'); const before = !!C.frameOf(he).exact;
  house.scale.setScalar(30); house.updateMatrixWorld(true); C.refitCollider('house'); const he2 = C.colliders.get('house');
  const inside = new THREE.Vector3(100, 0.3, 2); C.resolveColliders(inside, flat);
  check('a refit that makes a 180°-yawed room exact is read as exact (a body inside stays inside)', !before && !!he2.exact && !!C.frameOf(he2).exact && Math.abs(inside.z - 2) < 1e-6,
    JSON.stringify({ before, exact: !!he2.exact, frame: !!C.frameOf(he2).exact, z: inside.z }));
  // filed by its true footprint: a 2.3 m slab lying along +x from its origin is found at its far end
  box('far', 1, 2.3, 0.5, [0, 0, -s2, s2], [126.5, 0.5, 0]);   // local +y → world +x: x 126.5..128.8
  const end = C.surfaceUnder(128.7, 0, flat);
  check('a long thing lying down is found at its far end (filed by where it lies)', end.onto === 'far' && Math.abs(end.y - 1) < 1e-6, JSON.stringify(end));
  // a tall thing is a slim post while it stands; fallen, it's a log (its whole box), not a post at its centre
  box('tree', 0.3, 3, 0.3, [0, 0, s2, s2], [150, 0.15, 0]);    // x 147..150, y 0..0.3
  const log = C.surfaceUnder(147.4, 0, flat);
  check('a fallen tall thing is its whole box, not a post at its centre', C.colliders.get('tree').pillar && log.onto === 'tree' && Math.abs(log.y - 0.3) < 1e-6, JSON.stringify(log));
}

// review r5: the camera ray reads a fallen tall thing as the walker does (a log, not a post at its middle)
{
  const g = new THREE.BoxGeometry(0.6, 3, 0.6); g.translate(0, 1.5, 0); const m = new THREE.Mesh(g, undefined); m.updateMatrixWorld(true);
  C.fitCollider('trunk', m, { collide: 'box' }); const s2 = Math.SQRT1_2;
  m.quaternion.set(0, 0, -s2, s2); m.position.set(200, 0.3, 0); m.updateMatrixWorld(true); C.reindexCollider('trunk');   // x 200..203, y 0..0.6
  let t: any; try { t = C.raySegment(new THREE.Vector3(202.8, 0.3, -2), new THREE.Vector3(0, 0, 1), 10); } catch (e) { t = String(e); }
  check('the camera ray meets a fallen trunk near its end (it is a log to the ray too)', C.colliders.get('trunk').pillar && typeof t === 'number' && Math.abs(t - 1.7) < 1e-6, String(t));
}

// house I148 (#260): the per-lib cache is keyed by the lib fitCollider is given (entry.cacheKey): removing every collider
// wearing a lib releases it, and a second clone of a floor-shaped lib reuses the first one's lie probe
{
  const slab = () => { const g = new THREE.BoxGeometry(4, 0.2, 4); g.translate(0, 0.1, 0); const m = new THREE.Mesh(g, undefined); m.updateMatrixWorld(true); return m; };
  C.fitCollider('lib-a', slab(), { collide: 'box', lib: 'test/slab.glb' });
  const first = C.colliderCacheStats().libs.find((l: any) => l.lib === 'test/slab.glb');
  C.fitCollider('lib-b', slab(), { collide: 'box', lib: 'test/slab.glb' });
  const both = C.colliderCacheStats().libs.find((l: any) => l.lib === 'test/slab.glb');
  check('two clones of a lib hold two refs on one cache entry', first?.refs === 1 && both?.refs === 2, JSON.stringify({ first, both }));
  check('…and the first clone\'s lie probe is shared with the cache', both?.lie != null, JSON.stringify(both));
  C.removeCollider('lib-a'); C.removeCollider('lib-b');
  const gone = C.colliderCacheStats().libs.find((l: any) => l.lib === 'test/slab.glb');
  check('removing both releases the lib', gone === undefined, JSON.stringify(gone));
}

// a horizon-scale mesh (a landscape) is indexed once, not in millions of cells
{
  C.clearColliders();
  prop('island', { w: 16000, d: 16000, h: 0.2, collide: 'exact' });
  check('a horizon-scale mesh has bounded spatial-index storage', C.colliders.get('island').cells.length === 0);
  check('distant walking still finds a landscape floor', Math.abs(at(2000, 0.2, 0).ground - 0.2) < 1e-5);
  check('radius queries include a landscape exactly once', [...C.nearColliders(2000, 0, 30)].filter(([id]) => id === 'island').length === 1);
  check('camera rays still hit a landscape', C.raySegment(new THREE.Vector3(2000, 2, 0), new THREE.Vector3(0, -1, 0), 3) !== null);
  C.suspendCollider('island', true);   // carried, or set aside by a route plan (withoutColliders)
  check('a suspended landscape leaves every query', [...C.nearColliders(2000, 0, 30)].length === 0 && at(2000, 0.2, 0).ground < 0.1);
  C.suspendCollider('island', false);
  check('resumed, it is back exactly once', [...C.nearColliders(2000, 0, 30)].filter(([id]) => id === 'island').length === 1);
  C.removeCollider('island');
  check('removed landscapes leave no stale candidates', [...C.nearColliders(2000, 0, 30)].length === 0);
}

// WB1 (shiplist-probe, macOS): a grab can land before the thing's model is realized (no frame drawn between the create and
// the grab). The hold suspends the collider then; the fit that follows must not make the thing solid in my own hands.
// Suspension belongs to the id (the hold), not to whichever entry happens to exist.
console.log('These rows hold a crate while its collider is fitted.');
{
  const { bus } = await import('../../client/lib/base.js');
  C.clearColliders();
  C.suspendCollider('early', true);   // the holds message: no entry yet
  prop('early');
  check('I grab a crate before it has a collider. The collider arrives, and the crate does not block me.', at(0.4, 0, 0).push === 0, `push ${at(0.4, 0, 0).push}`);
  C.suspendCollider('early', false);   // released
  check('I put that crate down, and it blocks me.', at(0.4, 0, 0).push > 0.1);

  C.clearColliders(); prop('refit');
  C.suspendCollider('refit', true);
  prop('refit');   // a re-fit while held (a parts change, an unmount)
  check('I hold a crate, and its collider is fitted again. The crate does not block me.', at(0.4, 0, 0).push === 0 && C.isSuspended('refit'), `push ${at(0.4, 0, 0).push}`);
  C.suspendCollider('refit', false);
  check('I put that crate down, and it blocks me again.', at(0.4, 0, 0).push > 0.1);

  C.clearColliders(); prop('swap');
  C.suspendCollider('swap', true);
  bus.emit('realized', { id: 'swap', phase: 'swap' });   // a tier swap: the old object's collider goes, the new one is fitted
  prop('swap');
  check('I hold a crate, and its model is swapped for a finer one. The crate does not block me.', at(0.4, 0, 0).push === 0, `push ${at(0.4, 0, 0).push}`);
  C.suspendCollider('swap', false);
  check('I put the swapped crate down, and it blocks me.', at(0.4, 0, 0).push > 0.1);

  C.clearColliders(); prop('demote');
  C.suspendCollider('demote', true);
  bus.emit('realized', { id: 'demote', phase: 'demote' });   // a stand-in replaces it while held (no collider)
  prop('demote');   // promoted again, still held
  check('I hold a crate, and its model is swapped out and back in. The crate does not block me.', at(0.4, 0, 0).push === 0, `push ${at(0.4, 0, 0).push}`);

  C.clearColliders();   // everything cleared at once (tests, and server/build-check.ts around an upload's fit): no suspension survives it
  prop('demote');
  check('Clearing all colliders forgets which crates are held.', !C.isSuspended('demote') && at(0.4, 0, 0).push > 0.1);

  C.clearColliders();
  C.suspendCollider('gone', true);
  bus.emit('realized', { id: 'gone', phase: 'retire' });   // the thing left the world while held
  check('A crate that I hold leaves the world. It no longer counts as held.', !C.isSuspended('gone'));
  prop('gone');   // the same id born again (an undo)
  check('The same crate comes back, and it blocks me.', at(0.4, 0, 0).push > 0.1);
}

// #689: a mounted non-part child entity (e.g. furniture attached to a rotated building) collides at its world pose,
// not its local offset, and is not swallowed by its parent's localBox / buildExact.
console.log('\nmounted child entities (world pose):');
{
  C.clearColliders();
  const parent = new THREE.Group();
  parent.userData.entityId = 'house';
  parent.position.set(50, 0, 50);
  parent.rotation.y = Math.PI / 2;   // local +X → world -Z, local +Z → world +X; local [1, 0, 1] → world [51, 0, 49]
  const pMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), undefined);
  parent.add(pMesh);

  const child = new THREE.Group();
  child.userData.entityId = 'chair';
  const cMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 0.6, 1).translate(0, 0.3, 0), undefined);
  child.add(cMesh);
  child.position.set(1, 0, 1);
  parent.add(child);
  parent.updateMatrixWorld(true);

  C.fitCollider('house', parent, { collide: 'box', localFrame: true });
  C.fitCollider('chair', child, { collide: 'box', localFrame: true });

  // parent's localBox must not swallow the mounted non-part child
  const hBox = C.colliders.get('house').box;
  check('parent localBox excludes mounted non-part child',
    Math.abs(hBox.max.x - 0.5) < 1e-6 && Math.abs(hBox.max.z - 0.5) < 1e-6,
    JSON.stringify([hBox.min.toArray(), hBox.max.toArray()]));

  // child collides at rotated world [51, 0, 49], not local [1, 0, 1] or unrotated [51, 0, 51]
  const atWorld = at(51.4, 0, 49);
  const atLocal = at(1.4, 0, 1);
  const atUnrot = at(51.4, 0, 51);
  check('mounted child collides at rotated world [51, 0, 49]', atWorld.push > 0.1, `push ${atWorld.push.toFixed(3)}`);
  check('mounted child does NOT collide at local [1, 0, 1] or unrotated [51, 0, 51]',
    atLocal.push === 0 && atUnrot.push === 0, `local ${atLocal.push.toFixed(3)} unrot ${atUnrot.push.toFixed(3)}`);
  const under = C.surfaceUnder(51, 49, flat);
  check('surfaceUnder finds mounted child at [51, 49]', under.onto === 'chair' && Math.abs(under.y - 0.6) < 1e-6, JSON.stringify(under));
  const ctr = C.entityWorldCenter('chair');
  check('entityWorldCenter reports [51, 0.3, 49]',
    !!ctr && Math.abs(ctr.x - 51) < 1e-6 && Math.abs(ctr.y - 0.3) < 1e-6 && Math.abs(ctr.z - 49) < 1e-6,
    JSON.stringify(ctr?.toArray()));
  const rayHit = C.raySegment(new THREE.Vector3(51, 0.3, 46), new THREE.Vector3(0, 0, 1), 10);
  check('raySegment hits mounted child at world pose', typeof rayHit === 'number' && Math.abs(rayHit - 2.5) < 1e-6, String(rayHit));
  const seat = C.findSeat(new THREE.Vector3(51.8, 0, 49), 1.2);
  check('findSeat finds mounted child at world pose with inherited yaw',
    seat?.id === 'chair' && Math.abs(seat.x - 51) < 1e-6 && Math.abs(seat.z - 49) < 1e-6 && Math.abs(seat.yaw - Math.PI / 2) < 1e-6,
    JSON.stringify(seat));
  const room = C.bodyRoom(51, 0.1, 49, AVATAR);
  check('bodyRoom detects inside mounted child at world pose', room.inside === true, JSON.stringify(room));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
