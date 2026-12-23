// bun test/client/book-rig-test.ts — client/lib/realize/book-rig.js posed on the CPU (no renderer, no canvas pixels): at every
// bookmark, opened and shut by either cover, every pose is finite, the case rests on the table, a shut book's boards lie flat, and
// closing the back cover leaves the front one where it lay.
import * as THREE from "../../client/node_modules/three/build/three.webgpu.js";
import * as TSL from "../../client/node_modules/three/build/three.tsl.js";
import { makeBookRig, solveWrapLayout } from "../../client/lib/realize/book-rig.js";
import { bookBox, bookSize, bookTops, leavesOf, spineOf } from "../../shared/book.js";
import { suite } from "../gate/suite.ts";
const S = suite("book-rig"), { check } = S;
// a canvas with no pixels: the rig draws its cloth and paper into one as it is built
const canvas = () => ({ width: 0, height: 0, getContext: () => ({ fillRect() {}, putImageData() {}, drawImage() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
  createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }), getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }) }) });
function rigOf(pages: number, thickness: number, boardLen = 0.14, halfH = 0.1): any {
  const was = globalThis.document, m = new THREE.MeshStandardNodeMaterial(); (globalThis as any).document = { createElement: canvas };
  const spec = { boardLen, halfH, halfT: thickness / 2, ...spineOf(thickness) };
  try { return makeBookRig(THREE, { ...spec, uJoint: solveWrapLayout(spec), pages, openAt: 1, liningFit: true }, { cloth: m, lining: m, edge: m, spread: m }, { tsl: TSL, log: () => {} }); }
  finally { (globalThis as any).document = was; }
}
const EPS = 2e-6;   // metres
for (const [leaves, thickness] of [[12, 0.012], [178, 0.02555], [502, 0.058]]) {
  const rig = rigOf(leaves, thickness), last = rig.caseBones.length - 1; rig.layFlat();
  const at = (i: number) => rig.caseBones[i].getWorldPosition(new THREE.Vector3());
  const pose = (k: number, side: string) => { rig.setOpen(k, side); rig.root.updateWorldMatrix(true, true); return rig.probe(); };
  const wild: string[] = [], lifted: string[] = [], tilted: string[] = [], slid: string[] = []; let poses = 0;
  for (const page of [0, 1, Math.floor(rig.maxPage / 2), rig.maxPage - 1, rig.maxPage]) for (const side of ["front", "back"]) {
    rig.setPage(page); let lay: any = null;
    for (const k of [1, 0.75, 0.5, 0.25, 0]) {
      poses++; const { body, joints: { back, front } } = pose(k, side), here = `page ${page} ${side} ${k}`;
      if (!body.every(Number.isFinite)) wild.push(here);
      const off = Math.min(...[0, back, front, last].map((i) => at(i).y)) + thickness / 2;
      if (!(Math.abs(off) < EPS)) lifted.push(`${here}: ${off.toExponential(1)}`);
      if (k === 0) for (const [a, b] of [[0, back], [front, last]]) if (!(Math.abs(at(a).y - at(b).y) < EPS)) tilted.push(here);
      if (side === "back") { const now = [at(front), at(last)]; lay ??= now; const far = Math.max(...now.map((p, i) => Math.hypot(p.x - lay[i].x, p.z - lay[i].z))); if (!(far < thickness / 3)) slid.push(`${here}: ${far.toFixed(3)}`); }
    }
  }
  check(`BR1 ${leaves} leaves: every pose is finite`, poses === 50 && !wild.length, wild.slice(0, 4));
  check(`BR2 ${leaves} leaves: the case rests on the table at every page, by either cover`, !lifted.length, lifted.slice(0, 4));
  check(`BR3 ${leaves} leaves: shut by either cover, both boards lie flat at every bookmark`, !tilted.length, tilted.slice(0, 4));
  check(`BR4 ${leaves} leaves: closing the back cover leaves the front one where it lay`, !slid.length, slid.slice(0, 4));
}
/** How deep polyline `up` stands on the wrong side of `low`, its neighbour in the pile, in metres (each: [x, y, arc length] from the fold). */
function through(up: number[][], low: number[][]) {
  let wrong = false, worst = 0;
  const off = ([x, y]: number[]) => { let best = Infinity; for (let j = 1; j < low.length; j++) { const [ax, ay] = low[j - 1], bx = low[j][0] - ax, by = low[j][1] - ay, t = Math.max(0, Math.min(1, ((x - ax) * bx + (y - ay) * by) / (bx * bx + by * by || 1e-18))); best = Math.min(best, Math.hypot(x - ax - bx * t, y - ay - by * t)); } return best; };
  for (let i = 1; i < up.length; i++) {
    const [ax, ay, s] = up[i - 1], rx = up[i][0] - ax, ry = up[i][1] - ay; if (s < 4e-4) continue;
    for (let j = 1; j < low.length; j++) { const [cx, cy, sl] = low[j - 1]; if (sl < 2e-4) continue;
      const qx = low[j][0] - cx, qy = low[j][1] - cy, den = rx * qy - ry * qx, t = ((cx - ax) * qy - (cy - ay) * qx) / den, u = ((cx - ax) * ry - (cy - ay) * rx) / den; if (t >= 0 && t < 1 && u >= 0 && u < 1) wrong = !wrong; }
    if (wrong) worst = Math.max(worst, off(up[i]));
  }
  return worst;
}
{ const rig = rigOf(178, 0.02555), cut: string[] = []; let seen = 0; rig.layFlat(); rig.setOpen(1, "front");
  for (const page of [0, 1, 6, 60, 120, 172, 174]) { rig.setPage(page);
    for (const phase of [0, 0.08, 0.2, 0.35, 0.5, 0.65, 0.8, 0.92, 1]) { rig.poseTurn(phase, 1); const c = rig.probe().centre;
      for (const i of [c - 2, c - 1, c, c + 1]) { if (i < 0 || i + 1 >= 178) continue; seen++; const deep = Math.max(through(rig.sheet(i), rig.sheet(i + 1)), through(rig.sheet(i + 1), rig.sheet(i))); if (deep > 1e-4) cut.push(`page ${page} phase ${phase} sheets ${i - c}/${i - c + 1}: ${(deep * 1000).toFixed(2)} mm`); } } }
  check("BR5 a page goes over without cutting through the ones it leaves and the ones it comes to (seven openings, nine phases)", seen > 200 && !cut.length, cut.slice(0, 6)); }
{ const rig = rigOf(178, 0.02555), hid: string[] = []; rig.layFlat(); rig.setOpen(1, "front");
  for (const page of [1, 6, 20, 90, 170, 174]) { rig.setPage(page); const p = rig.probe(), wall: number[][] = [], back: number[][] = []; for (let i = p.cs.GB; i <= p.cs.GF1; i++) { wall.push(p.lining(i)); back.push(p.outer(i)); }
    for (const i of [p.centre - 1, p.centre]) for (const [x, y, s] of rig.sheet(i)) { if (s > 3e-3) break; let near = Infinity, side = 0;
      for (let j = 1; j < wall.length; j++) { const [ax, ay] = wall[j - 1], ux = wall[j][0] - ax, uy = wall[j][1] - ay, t = Math.max(0, Math.min(1, ((x - ax) * ux + (y - ay) * uy) / (ux * ux + uy * uy))), d = Math.hypot(x - ax - ux * t, y - ay - uy * t);
        if (d < near) { near = d; side = (ux * (y - ay) - uy * (x - ax)) * (ux * (back[j][1] - ay) - uy * (back[j][0] - ax)); } }
      if (side > 0 && near > 1e-4) { hid.push(`page ${page} sheet ${i - p.centre}: ${(near * 1000).toFixed(2)} mm behind`); break; } } }
  check("BR6 the open pages start in front of the spine's lining, not behind it (a crack in the gutter shows it)", !hid.length, hid.slice(0, 4)); }
{ const rig = rigOf(178, 0.02555), box = (o: any) => { const b = new THREE.Box3(); o.updateWorldMatrix(true, true); o.traverse((m: any) => { if (m.isMesh) { m.geometry.computeBoundingBox(); b.union(m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld)); } }); return b; };
  rig.layFlat(); const bad: string[] = [];
  for (const side of ["front", "back"]) { rig.setOpen(1, side); rig.setPage(side === "back" ? rig.maxPage : 0); rig.setOpen(0, side); rig.root.updateWorldMatrix(true, true);
    const still = rig.still(), b = box(still), tris = still.children.reduce((n: number, m: any) => n + m.geometry.index.count / 3, 0), want = 0.14 + 0.02555 * 0.3;
    if (Math.abs(b.max.x - b.min.x - want) > 5e-4 || Math.abs(b.max.y - b.min.y - 0.02555) > 1e-3 || Math.abs(b.max.z - b.min.z - 0.2) > 1e-4 || tris > 3500 || still.children.length !== 3) bad.push(`${side}: ${b.min.toArray()} ${b.max.toArray()} ${tris}`); }
  check("BR7 the still copy of a shut book is as large as the book, by either cover, in three draws and under 3,500 triangles", !bad.length, bad); }
/** How far any sheet lies behind the inner face of a cover, metres: along the board, from 8 mm past its joint. */
function behind(rig: any) {
  const p = rig.probe(); let worst = 0, leaf = -1;
  for (const [a, b] of [[p.cs.GF1, p.cs.n - 1], [p.cs.GB, 0]]) {
    const A = p.lining(a), B = p.lining(b), L = Math.hypot(B[0] - A[0], B[1] - A[1]), ux = (B[0] - A[0]) / L, uy = (B[1] - A[1]) / L, m = Math.round((a + b) / 2), I = p.lining(m), O = p.outer(m), side = Math.sign((I[0] - O[0]) * -uy + (I[1] - O[1]) * ux);
    for (let i = 0; i < rig.metrics.N_LEAF; i++) for (const [x, y] of rig.sheet(i)) { const along = (x - A[0]) * ux + (y - A[1]) * uy, off = side * ((x - A[0]) * -uy + (y - A[1]) * ux); if (along > 0.008 && along < L && -off > worst && -off < 0.1) { worst = -off; leaf = i; } }
  }
  return { worst, leaf };
}
/** The lowest a sheet reaches over the table it lies on, metres. */
const lowest = (rig: any, thickness: number) => { const v = new THREE.Vector3(); let low = Infinity; rig.root.updateWorldMatrix(true, true); for (let i = 0; i < rig.metrics.N_LEAF; i++) for (const [x, y] of rig.sheet(i)) low = Math.min(low, rig.frames.pageFrame.localToWorld(v.set(x, y, 0)).y); return low + thickness / 2; };
{ const out: string[] = [];
  for (const [leaves, thickness, page] of [[178, 0.02555, 79], [502, 0.058, 225], [502, 0.058, 300], [32, 0.012, 9], [17, 0.012, 6], [178, 0.02555, 130]]) for (const side of ["front", "back"]) {
    const rig = rigOf(leaves, thickness); rig.layFlat(); rig.setPage(page); rig.setOpen(0, side);
    for (let q = 1; q <= 24; q++) { rig.setOpen(q / 24, side); const { worst, leaf } = behind(rig); if (worst > 5e-4) out.push(`${leaves} leaves at ${page}, ${side}, ${q}/24: leaf ${leaf} ${(worst * 1000).toFixed(1)} mm`); } rig.dispose(); }
  for (const page of [6, 7, 8]) { const rig = rigOf(17, 0.03); rig.setOpen(1, "front"); rig.setPage(page); const { worst, leaf } = behind(rig); if (worst > 8e-4) out.push(`30 mm thick, open at ${page}: leaf ${leaf} ${(worst * 1000).toFixed(1)} mm`); rig.dispose(); }
  check("BR8 the pages go up with a cover on its inner side, and lie there: never behind it", !out.length, out.slice(0, 5)); }
{ const bad: string[] = [];
  for (const thickness of [0.002, 0.003, 0.004, 0.006, 0.008]) { const rig = rigOf(17, thickness); rig.layFlat(); rig.setOpen(1, "front"); for (const page of [0, 4, 8, 12, rig.maxPage]) { rig.setPage(page); const { worst } = behind(rig), low = lowest(rig, thickness); if (worst > 3e-4 || low < -2e-4) bad.push(`${thickness * 1000} mm at ${page}: ${(worst * 1000).toFixed(2)} behind, ${(low * 1000).toFixed(2)} over the table`); } rig.dispose(); }
  check("BR9 a slim book has thin boards and pages that lie on them, over the table", !bad.length, bad.slice(0, 5)); }
{ const bad: string[] = [];
  for (const [leaves, thickness, from, n] of [[102, 0.018, 0, 50], [178, 0.02555, 0, 87], [252, 0.033, 125, 125]]) { const rig = rigOf(leaves, thickness); rig.layFlat(); rig.setOpen(1, "front"); rig.setPage(from);
    for (let q = 1; q < 24; q++) { rig.poseTurn(q / 24, n); const low = lowest(rig, thickness), p = rig.probe(); let sharp = 0;
      for (const i of [p.centre, p.centre + n - 1]) { const s = rig.sheet(i); for (let c = 2; c < s.length; c++) if (s[c - 2][2] > 0.004) { const a = Math.atan2(s[c - 1][1] - s[c - 2][1], s[c - 1][0] - s[c - 2][0]), b = Math.atan2(s[c][1] - s[c - 1][1], s[c][0] - s[c - 1][0]); sharp = Math.max(sharp, Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)))); } }
      if (sharp > 0.9 || low < -2e-4) bad.push(`${leaves} leaves, ${n} from ${from}, ${q}/24: ${(sharp * 57.3).toFixed(0)} degrees, ${(low * 1000).toFixed(1)} mm over the table`); } rig.dispose(); }
  check("BR10 a long skip folds no sheet and takes none through the table", !bad.length, bad.slice(0, 5)); }
{ const rig = rigOf(178, 0.02555), faces = () => rig.leafField.draws.reduce((n: number, d: any) => n + d.faces.n, 0); rig.setOpen(1, "front"); rig.setPage(85); const open = faces(), bare: number[] = []; for (let q = 11; q > 0; q--) { rig.setOpen(q / 24, "front"); if (rig.probe().caseState && !faces()) bare.push(q); }
  check("BR11 a pile that drops off a shutting cover has paper on top", open === 0 && !bare.length, { open, bare }); }
{ const rig = rigOf(102, 0.05, 1, 0.7), v = new THREE.Vector3(), far: string[] = []; rig.setOpen(1, "front"); for (const page of [0, 50, 100]) { rig.setPage(page); rig.root.updateWorldMatrix(true, true); const c = rig.root.getObjectByName("case"), ball = c.boundingSphere.clone().applyMatrix4(c.matrixWorld);
    for (const b of rig.caseBones) for (const z of [-0.7, 0.7]) { b.getWorldPosition(v); const d = Math.hypot(v.distanceTo(new THREE.Vector3(ball.center.x, v.y, ball.center.z)), z, v.y - ball.center.y); if (d > ball.radius) far.push(`page ${page}: ${(d - ball.radius).toFixed(2)} m past it`); } }
  check("BR12 a cover a metre wide is not culled while it is seen: the sphere it is judged by holds all of it", !far.length, far.slice(0, 3)); }
{ const rig = rigOf(178, 0.02555), at = () => { rig.root.updateWorldMatrix(true, true); return [0, 20, rig.caseBones.length - 1].map((i: number) => rig.caseBones[i].getWorldPosition(new THREE.Vector3())); }, hop = (a: any[], b: any[]) => Math.max(...a.map((p, i) => p.distanceTo(b[i])));
  rig.layFlat(); rig.setOpen(1, "back"); rig.setPage(170); rig.setOpen(0, "back"); const lay = at(); rig.setPage(90, true); const told = at(); rig.setOpen(0.002, "back"); const first = at(); rig.setOpen(1, "back"); rig.setPage(90); const open = at(); const other = rigOf(178, 0.02555); other.layFlat(); other.setOpen(1, "back"); other.setPage(90); const same = other.caseBones.map((b: any) => b.getWorldPosition(new THREE.Vector3())); other.root.updateWorldMatrix(true, true);
  check("BR13 shut from its back and opened at another page it doesn't hop: it travels while the cover opens, and ends where that page lies", hop(lay, told) < 5e-4 && hop(told, first) < 1e-3 && hop(open, [0, 20, other.caseBones.length - 1].map((i: number) => other.caseBones[i].getWorldPosition(new THREE.Vector3()))) < 1e-4 && same.length > 0, { told: hop(lay, told), first: hop(told, first) }); }
{ const rig = rigOf(502, 0.058); rig.setOpen(1, "front"); const took: number[] = []; for (const page of [100, 200, 300, 400]) { rig.setPage(page); for (let q = 0; q < 8; q++) { const t = performance.now(); rig.poseTurn(0.1 + q / 10, 1); took.push(performance.now() - t); } } took.sort((a, b) => a - b);
  check("BR14 a page of a thousand-page book in the air costs a few milliseconds a frame, wherever it is open", took[took.length >> 1] < 25, { median: took[took.length >> 1], worst: took.at(-1) }); }
{ // how far apart two neighbours lie near their folds, and how deep one lies in the other, as one looks along them from the tail
  const near = (lo: number[][], hi: number[][]) => { let gap = 0, cut = 0;
    for (const [x, y, s] of hi) { if (s < 0.0015 || s > 0.025) continue; let best = Infinity, side = 0;
      for (let j = 1; j < lo.length && lo[j - 1][2] < s + 0.006; j++) { if (lo[j][2] < s - 0.006) continue; const [ax, ay] = lo[j - 1], dx = lo[j][0] - ax, dy = lo[j][1] - ay, u = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1e-18))), d = Math.hypot(x - ax - dx * u, y - ay - dy * u); if (d < best) { best = d; side = dx * (y - ay) - dy * (x - ax); } }
      if (side <= 0) gap = Math.max(gap, best); else cut = Math.max(cut, best); }
    return [gap, cut]; };
  const bad: string[] = [];
  for (const [leaves, thickness, page] of [[502, 0.058, 225], [502, 0.058, 60], [178, 0.02555, 60], [178, 0.02555, 130], [102, 0.018, 30]]) { const rig = rigOf(leaves, thickness); rig.layFlat(); rig.setPage(page); rig.setOpen(0, "front");
    for (let q = 1; q <= 12; q++) { rig.setOpen(q / 12, "front"); const { centre } = rig.probe(); let was = rig.sheet(0); for (let i = 1; i < leaves; i++) { const now = rig.sheet(i); if (i !== centre) { const [gap, cut] = near(was, now); if (gap > 5e-4 || cut > 3e-4) bad.push(`${leaves} leaves at ${page}, ${q}/12, sheets ${i - 1}/${i}: ${(gap * 1000).toFixed(2)} apart, ${(cut * 1000).toFixed(2)} in one another`); } was = now; } } rig.dispose(); }
  check("BR15 no light between two sheets of a pile, and none in another, while a book opens at its bookmark", !bad.length, bad.slice(0, 6)); }
{ const bad: string[] = []; // the book's box and the heights things stand at (shared/book.js) against the rig, posed as books.js poses it
  for (const pages of [2, 8, 24, 200, 351, 1000]) { const v = { src: "x", pages, width: 0.14, height: 0.2 }, { t } = bookSize(v), { lip, round } = spineOf(t), rig = rigOf(leavesOf(pages), t), at = new THREE.Vector3(), bones = () => { rig.root.updateWorldMatrix(true, true); return rig.caseBones.map((b: any) => b.getWorldPosition(new THREE.Vector3())); };
    rig.layFlat(); rig.root.position.set((lip + round) / 2, -rig.seatBox().min.y, 0); const last = Math.min(rig.maxPage, Math.floor(pages / 2));
    for (const s of new Set([0, 0.1, 0.25, 0.4, 0.5, 0.65, 0.8, 1].map((x) => Math.round(x * last)))) { const page = Math.max(1, 2 * s), off = (what: string, is: number, said: number, most: number) => { if (Math.abs(is - said) > most) bad.push(`${pages} pages at ${page}: ${what} ${(is * 1000).toFixed(1)}, said to be ${(said * 1000).toFixed(1)} mm`); };
      rig.setOpen(1, "front"); rig.setPage(s); const open = bones(), low = Math.min(...open.map((p: any) => p.y)), half = (i: number) => { const l = rig.sheet(i), L = l.at(-1)[2], on = l.filter(([, , a]: number[]) => a > 0.25 * L && a < 0.8 * L).map(([x, y]: number[]) => rig.frames.pageFrame.localToWorld(at.set(x, y, 0)).y - low); return on.reduce((x: number, y: number) => x + y, 0) / on.length; };
      const box = bookBox({ ...v, open: true, page }), tops = bookTops({ ...v, open: true, page }); off("left edge", Math.min(...open.map((p: any) => p.x)), box[0][0], 0.004 + 0.1 * t); off("left page", half(s), tops[0], 0.002 + 0.2 * t); off("right page", half(s + 1), tops[1], 0.002 + 0.2 * t);
      if (2 * s > pages / 2) { rig.setOpen(0, "back"); const xs = bones().map((p: any) => p.x), shut = bookBox({ ...v, open: false, page }); off("shut on its back, its spine", Math.max(...xs), shut[1][0], 0.004 + 0.07 * t); rig.setOpen(1, "back"); } } rig.dispose(); }
  check("BR16 the box of a book and the heights of its halves, as everybody computes them, are those of the drawn one", !bad.length, bad.slice(0, 6)); }
{ const out: string[] = []; // a page goes over in 54 frames: how far do the two lying beside it hop in one of them
  for (const [leaves, thickness, openings] of [[178, 0.02555, [0, 9, 29, 84, 133, 160, 169]], [52, 0.013, [23, 26]], [502, 0.058, [0, 96, 206, 290]]] as [number, number, number[]][]) { const rig = rigOf(leaves, thickness); rig.layFlat(); rig.setOpen(1, "front");
    for (const p of openings) { rig.setPage(p); for (const leaf of [p, p + 2]) { let was: number[][] | null = null, before = 0, worst = 0; for (let q = 0; q <= 54; q++) { rig.poseTurn(q / 54, 1); const now: number[][] = rig.sheet(leaf); let step = 0; if (was && was.length === now.length) for (let c = 1; c < now.length; c++) step = Math.max(step, Math.hypot(now[c][0] - was[c][0], now[c][1] - was[c][1])); if (step > 4 * before + 2e-4) worst = Math.max(worst, step); before = step; was = now; }
      if (worst > 9e-4) out.push(`${leaves} leaves at ${p}, sheet ${leaf}: ${(worst * 1000).toFixed(1)} mm in one frame`); } } rig.dispose(); }
  check("BR17 while a page goes over, the pages that lie beside it don't tremble", !out.length, out.slice(0, 8)); }
{ const out: string[] = []; // folds lie further apart than paper is thick: between two open pages each one's foot reaches past the middle, and no further than the other fold
  for (const [leaves, thickness] of [[14, 0.012], [102, 0.018], [178, 0.02555], [502, 0.058]] as const) { const rig = rigOf(leaves, thickness), last = rig.maxPage, first = leaves - last - 1; rig.layFlat(); rig.setOpen(1, "front");
    const foot = (i: number): number[] => { let f: number[] = []; rig.root.traverse((o: any) => { const b = o.userData?.book; if (!b?.rows) return; const d = b.rows.image.data, e = (b.row * b.grid.x + b.grid.z) * 4; if (/_recto_/.test(o.name) && d[e] === i) f = [d[e + 2], d[e + 3]]; }); return f; };
    for (const page of [0, 1, last >> 1, last - 1]) for (const phase of [null, 0.2, 0.45, 0.8]) { rig.setPage(page); if (phase !== null) rig.poseTurn(phase, 1); const c = first + page;
      for (const [i, j] of phase === null ? [[c - 1, c]] : [[c - 1, c], [c, c + 1]]) { const [p, q] = [rig.sheet(i)[0], rig.sheet(j)[0]], dx = q[0] - p[0], dy = q[1] - p[1], wide = dx * dx + dy * dy, [a, b] = [foot(i), foot(j)].map(([x, y]) => (x * dx + y * dy) / wide); if (!(a > 0.5 && b > 0.5 && a < 1 && b < 1)) out.push(`${leaves} leaves, page ${page}, ${phase ?? "still"}: ${a} and ${b} of the way between ${i} and ${j}`); } } rig.dispose(); }
  check("BR18 looking down into the gutter one sees paper, never between two folds at the cloth under them", !out.length, [out.length, ...out.slice(0, 5)]); }
{ const out: string[] = [], rig = rigOf(502, 0.058), high: number[] = []; rig.layFlat(); rig.setOpen(1, "front"); // what the card is given: which leaves have faces, and how far each one's cut edges reach
  rig.root.traverse((o: any) => { if (o.name === "book_coarse_walls") { const g = o.geometry.attributes; for (let q = 0; q < g.col.count; q++) if (g.normal.getZ(q)) high[g.col.getX(q)] = Math.abs(g.position.getY(q)); } });
  for (const n of [417, 90, 30]) { rig.setPage(2); let most = 0; for (const phase of [0.2, 0.35, 0.5, 0.7, 0.9]) { rig.poseTurn(phase, n); const face = new Set<number>(), reach = new Map<number, number>(), first = 502 - rig.maxPage - 1 + 2;
      rig.root.traverse((o: any) => { const b = o.userData?.book, faces = /_faces$/.test(o.name), walls = /_walls$/.test(o.name); if (!b?.rows || !o.visible) return; const d = b.rows.image.data, end = (row: number) => (row * b.grid.x + b.grid.z) * 4;
        if (faces || walls) for (let q = 0; q < o.geometry.instanceCount; q++) { const e = end(o.geometry.attributes.row.getX(q)); if (faces) face.add(d[e]); else reach.set(d[e], Math.abs(d[e + 1])); } else if (/_(recto|verso)_/.test(o.name)) face.add(d[end(b.row)]); });
      const air = Array.from({ length: n }, (_, j) => first + j); most = Math.max(most, air.filter((i) => face.has(i)).length); if (air.some((i) => !reach.has(i))) out.push(`${n} at ${phase}: a leaf without cut edges`);
      for (let j = 1; j < n; j++) { const a = air[j - 1], b = air[j]; if (face.has(a) && face.has(b)) continue; const p = rig.sheet(a), q = rig.sheet(b); if (p.length !== q.length) continue; for (let c = 3; c < p.length; c++) { let gap = Infinity; for (let k = 1; k < p.length; k++) { const ax = p[k - 1][0], ay = p[k - 1][1], bx = p[k][0] - ax, by = p[k][1] - ay, t = Math.min(1, Math.max(0, ((q[c][0] - ax) * bx + (q[c][1] - ay) * by) / (bx * bx + by * by))); gap = Math.min(gap, Math.hypot(q[c][0] - ax - bx * t, q[c][1] - ay - by * t)); } const wide = high[c] * (reach.get(a)! + reach.get(b)!); if (gap > wide + 2e-5) out.push(`${n} at ${phase}: leaves ${a} and ${b} are ${(gap * 1000).toFixed(3)} mm apart at column ${c}, their edges reach ${(wide * 1000).toFixed(3)}`); } } }
    if (n > 40 ? most > 90 || most < 30 : most !== n) out.push(`${n} sheets: ${most} with faces`); }
  rig.dispose(); check("BR19 a thick bundle goes over in clumps of a few sheets, and a clump is closed: no slits, no more lines than a picture has room for", !out.length, [out.length, ...out.slice(0, 6)]); }
{ const out: string[] = []; // the cut edges of a pile, at every column, against the true distance to the sheet above
  for (const [leaves, thickness] of [[14, 0.012], [102, 0.018], [178, 0.02555], [502, 0.058]] as const) { const rig = rigOf(leaves, thickness), last = rig.maxPage, first = leaves - last - 1; rig.layFlat(); const high = new Map<string, number[]>(), reach = new Map<number, [number, string]>();
    rig.root.traverse((o: any) => { const kind = /^book_(.*)_walls$/.exec(o.name)?.[1]; if (kind) { const g = o.geometry.attributes, h: number[] = []; for (let q = 0; q < g.col.count; q++) if (g.normal.getZ(q)) h[g.col.getX(q)] = Math.abs(g.position.getY(q)); high.set(kind, h); } });
    for (const page of [0, 2, last >> 2, last >> 1, last - 2, last]) for (const [k, side] of [[1, "front"], [0.55, "front"], [0.55, "back"]] as const) { rig.setOpen(1, side); rig.setPage(page); rig.setOpen(k, side); reach.clear();
      rig.root.traverse((o: any) => { const kind = /^book_(.*)_walls$/.exec(o.name)?.[1], b = o.userData?.book; if (kind && o.visible) for (let q = 0; q < o.geometry.instanceCount; q++) { const e = (o.geometry.attributes.row.getX(q) * b.grid.x + b.grid.z) * 4, d = b.rows.image.data; reach.set(d[e], [Math.abs(d[e + 1]), kind]); } });
      const c0 = first + page; let worst = 0, at = ""; for (let i = 0; i < leaves; i++) { const on = i < c0 - 1 ? i + 1 : i > c0 ? i - 1 : -1; if (on < 0) continue; const p = rig.sheet(on), q = rig.sheet(i), [ri, ki] = reach.get(i)!, [ro, ko] = reach.get(on)!;
        for (let c = 2; c < q.length; c++) { let gap = Infinity, near = 0; const s = q[c][2]; if (s > 0.96 * q.at(-1)[2]) break; for (let k2 = 1; k2 < p.length; k2++) { if (Math.abs(p[k2][2] - s) > 0.02) continue; const ax = p[k2 - 1][0], ay = p[k2 - 1][1], bx = p[k2][0] - ax, by = p[k2][1] - ay, t = Math.min(1, Math.max(0, ((q[c][0] - ax) * bx + (q[c][1] - ay) * by) / (bx * bx + by * by || 1))), d = Math.hypot(q[c][0] - ax - bx * t, q[c][1] - ay - by * t); if (d < gap) { gap = d; near = k2; } }
          const slit = gap - high.get(ki)![c] * ri - high.get(ko)![near] * ro; if (gap < Infinity && slit > worst) { worst = slit; at = `leaf ${i} under ${on}, ${(s * 1000).toFixed(1)} mm from the fold`; } } }
      if (worst > 2.5e-5) out.push(`${leaves} leaves, page ${page}, ${side} ${k}: ${(worst * 1000).toFixed(3)} mm, ${at}`); } rig.dispose(); }
  check("BR20 no slit shows between the cut edges of a pile, open or with a cover half way", !out.length, [out.length, ...out.slice(0, 70)]); }
{ const rig = rigOf(102, 0.018, 0.15, 0.11), g = rig.caseMesh.geometry.attributes, kind = [0, 0, 0], far: number[] = [], m = rig.metrics; // what the cover's material goes by: where a point lies on the case, in metres, and which face it is on
  for (let v = 0; v < g.plain.count; v++) { const k = g.plain.getX(v); kind[k]++; const x = g.cloth.getX(v), y = g.cloth.getY(v); if (k === 0 && !(x >= -1e-6 && x <= m.S_END + 1e-6 && Math.abs(y) <= m.HALF_H + 1e-6)) far.push(v); if (k === 2 && !(y >= -1e-3 && y <= m.BOARD_TH + 1e-3 && (x <= m.S_END + 1e-6 || Math.abs(x - 10) <= m.HALF_H + 1e-6))) far.push(v); }
  check("BR21 every point of the covering knows its place: on the outside, turned in, or on a board's very edge", kind.every((n) => n > 0) && !far.length, { kind, far: far.length }); rig.dispose(); }
S.done();
