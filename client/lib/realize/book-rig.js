import { mulberry32 } from '../../../shared/rand.js';
import { kindOf, ownValue, ownTexture, sharpen, TAU, canvas2d } from './book-cover.js';

const DEFAULTS = {
  boardTh: 0.0025, lip: 0.0056, round: 0.0024, uJoint: 0.4573,
  pages: 26, openAt: 1, angle: 180, pageAngle: 179,
  square: 0.0047, squareHT: 0.006, gutterIn: 0.0045,
};

/** uJoint for a composed wrap: solved so texel density is uniform along
 *  the developed cross-section (board+lip vs the spine round). */
export function solveWrapLayout({ boardLen, lip, round, halfT }) {
  let arc = 0;
  let px = lip + round * Math.cos(-Math.PI / 2);
  let py = halfT * Math.sin(-Math.PI / 2);
  for (let i = 1; i <= 26; i++) {
    const ph = -Math.PI / 2 + Math.PI * (i / 26);
    const x = lip + round * Math.cos(ph), y = halfT * Math.sin(ph);
    arc += Math.hypot(x - px, y - py); px = x; py = y;
  }
  return (boardLen + lip) / (2 * (boardLen + lip) + arc);
}

/** A hardcover to be posed. `spec`: its measures in metres (boardLen and halfH, a cover's width and half its height; halfT; lip and
 *  round, what the spine adds; uJoint, solveWrapLayout's) and `pages`, how many leaves it has. `materials`: {cloth, lining, edge,
 *  spread}. `hooks`: {tsl, onPageFace(material, texture or null), log}. Its root stands upright until layFlat(). How it lies and
 *  turns, and why: docs/research/book-rig.md */
export function makeBookRig(THREE, specIn, materials, hooks = {}) {
  const spec = Object.assign({}, DEFAULTS, specIn);
  if (spec.jointX === undefined) spec.jointX = spec.boardLen / 2;
  if (spec.foreX === undefined) spec.foreX = spec.boardLen - spec.jointX;
  const {
    boardLen: BOARD_LEN, halfH: HALF_H, halfT: HALF_T,
    lip: LIP, round: SPINE_D, uJoint: U_JOINT,
    pages: N_LEAF, openAt, angle, pageAngle,
    square: SQUARE, squareHT: SQUARE_HT, gutterIn: GUTTER_IN,
  } = spec;
  const BOARD_TH = Math.min(spec.boardTh, 0.5 * HALF_T);
  const clothMat = materials.cloth;
  const innerMat = materials.lining || clothMat;
  const edgeMat = materials.edge || innerMat;
  const spreadMat = materials.spread || innerMat;
  const trimMat = materials.trim || (clothMat.userData.trims ? clothMat : clothMat.clone());
  trimMat.side = THREE.DoubleSide;
  const onPageFace = hooks.onPageFace || (() => {});
  const tsl = hooks.tsl || (typeof THREE.Fn === 'function' ? THREE : null);
  if (!tsl) throw new Error('[bookRig] no TSL: pass hooks.tsl (three/tsl) or a THREE build that includes it');
  const log = hooks.log || ((m) => console.log(m));

  function skinByCoord(geo, coord, boneS) {
    const n = coord.length;
    const idx = new Uint16Array(n * 4);
    const wgt = new Float32Array(n * 4);
    const last = boneS.length - 1;
    for (let v = 0; v < n; v++) {
      const c = coord[v];
      let i = 0;
      while (i < last - 1 && boneS[i + 1] < c) i++;
      const span = Math.max(1e-9, boneS[i + 1] - boneS[i]);
      const f = Math.max(0, Math.min(1, (c - boneS[i]) / span));
      idx[v * 4] = i; idx[v * 4 + 1] = i + 1;
      wgt[v * 4] = 1 - f; wgt[v * 4 + 1] = f;
    }
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4));
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(wgt, 4));
  }

  function makeChain(boneS) {
    const bones = [];
    for (let i = 0; i < boneS.length; i++) {
      const b = new THREE.Bone();
      b.name = `b${i}`;
      b.position.x = i === 0 ? boneS[0] : boneS[i] - boneS[i - 1];
      if (i > 0) bones[i - 1].add(b);
      bones.push(b);
    }
    return bones;
  }

  function bindSkinned(geo, mat, bones, parent) {
    const mesh = new THREE.SkinnedMesh(geo, mat);
    parent.add(mesh);
    mesh.add(bones[0]);
    mesh.updateMatrixWorld(true);
    mesh.bind(new THREE.Skeleton(bones));
    mesh.frustumCulled = true;
    mesh.userData.noSupportCheck = true;
    const reach = Math.hypot(S_END, HALF_H) + 2 * BOARD_TH;
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), reach);
    mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(), reach);
    return mesh;
  }

  function poseChain(bones, dirAt) {
    let prev = 0;
    for (let i = 0; i < bones.length; i++) {
      const a = dirAt(i);
      bones[i].rotation.z = a - prev;
      prev = a;
    }
  }

  function frame(parent, X, Y, Z, origin) {
    const g = new THREE.Group();
    g.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(X, Y, Z));
    g.position.copy(origin);
    parent.add(g);
    return g;
  }
  const EX = () => new THREE.Vector3(1, 0, 0);
  const EY = () => new THREE.Vector3(0, 1, 0);
  const EZ = () => new THREE.Vector3(0, 0, 1);

  const root = new THREE.Group();
  root.name = 'book';
  const body = new THREE.Group();
  root.add(body);
  const JOINT_X = spec.jointX;
  const FORE_X = spec.foreX;
  const caseFrame = frame(body, EX().negate(), EZ(), EY(),
    new THREE.Vector3(FORE_X, 0, -HALF_T));

  const CS = [];
  const push = (x, y, u) => {
    const p = { x, y, u, s: 0 };
    if (CS.length) {
      const q = CS[CS.length - 1];
      p.s = q.s + Math.hypot(x - q.x, y - q.y);
    }
    CS.push(p);
  };
  const NB = 43, NS = 26;
  const U_BOARD = U_JOINT * BOARD_LEN / (BOARD_LEN + LIP);
  for (let i = 0; i <= NB; i++) {
    const f = i / NB;
    push(-FORE_X + f * BOARD_LEN, -HALF_T, f * U_BOARD);
  }
  const I_GROOVE_B = CS.length - 1;
  push(JOINT_X + LIP, -HALF_T, U_JOINT);
  for (let i = 1; i <= NS; i++) {
    const ph = -Math.PI / 2 + Math.PI * (i / NS);
    push(JOINT_X + LIP + SPINE_D * Math.cos(ph), HALF_T * Math.sin(ph),
       U_JOINT + (1 - 2 * U_JOINT) * (i / NS));
  }
  const I_GROOVE_F0 = CS.length - 1;
  push(JOINT_X, HALF_T, (1 - U_JOINT) + (U_JOINT - U_BOARD));
  const I_GROOVE_F1 = CS.length - 1;
  for (let i = 1; i <= NB; i++) {
    const f = i / NB;
    push(JOINT_X - f * BOARD_LEN, HALF_T,
       (1 - U_JOINT) + (U_JOINT - U_BOARD) + f * U_BOARD);
  }
  for (let i = 0; i < CS.length; i++) {
    const a = CS[Math.max(0, i - 1)], b = CS[Math.min(CS.length - 1, i + 1)];
    const tx = b.x - a.x, ty = b.y - a.y;
    const l = Math.hypot(tx, ty) || 1;
    CS[i].ang = Math.atan2(ty, tx);
    CS[i].nx = ty / l; CS[i].ny = -tx / l;
  }
  const S_END = CS[CS.length - 1].s;
  const S_BEND0 = CS[I_GROOVE_B].s;
  const S_BEND1 = CS[I_GROOVE_F1].s;
  const S_GROOVE_F = CS[I_GROOVE_F0].s;
  const S_GROOVE_B = CS[I_GROOVE_B + 1].s;
  const BEVEL = 0.004, CM = [], AT = [];
  {
    const extra = [S_BEND0 - BEVEL, S_BEND0 - 0.7 * BEVEL, S_BEND0 - 0.35 * BEVEL, S_BEND1 + 0.35 * BEVEL, S_BEND1 + 0.7 * BEVEL, S_BEND1 + BEVEL]; let e = 0;
    for (let i = 0; i < CS.length; i++) {
      for (const p = CS[i - 1]; e < extra.length && extra[e] < CS[i].s + 0.0004; e++) if (p && extra[e] > p.s + 0.0004 && extra[e] < CS[i].s - 0.0004) CM.push({ s: extra[e], u: p.u + (CS[i].u - p.u) * (extra[e] - p.s) / (CS[i].s - p.s) });
      if (i === I_GROOVE_B + 1) CM.push({ ...CS[i], wall: 1 });
      AT[i] = CM.length; CM.push(CS[i]);
      if (i === I_GROOVE_F0) CM.push({ ...CS[i], wall: -1 });
    }
  }

  const caseBoneS = [0];
  for (let i = 1; i <= 3; i++) caseBoneS.push(S_BEND0 * (i / 3));
  for (let i = 1; i <= 24; i++)
    caseBoneS.push(S_BEND0 + (S_BEND1 - S_BEND0) * (i / 24));
  for (let i = 1; i <= 4; i++)
    caseBoneS.push(S_BEND1 + (S_END - S_BEND1) * (i / 4));
  const caseBones = makeChain(caseBoneS);

  const isBackRim = (s) => s > S_BEND0 + 1e-6 && s <= S_GROOVE_B + 1e-6;
  const isRound = (s) => s > S_GROOVE_B + 1e-6 && s < S_GROOVE_F - 1e-6;
  const isFrontRim = (s) => s >= S_GROOVE_F - 1e-6 && s < S_BEND1 - 1e-6;
  const smooth01 = (t) => { t = Math.min(1, Math.max(0, t)); return t * t * (3 - 2 * t); };
  const sweep = (k) => smooth01((k - 0.5) / 0.5);
  const tipTarget = (f) => Math.PI * f;
  const flatTarget = (f) => smooth01(2 * Math.min(f, 1 - f));
  const caseState = { f: 0.5, c: 0, tip: 0, beta: 0, alpha: 0, side: 'front' };
  const SHOULDER_MAX = 125 * Math.PI / 180, SHOULDER_R = 0.004;
  const roundDir = (s, sign) => { const r = restAng(s); return r + (Math.PI / 2 - r) * caseState.c + sign * caseState.tip; };
  const SHOULDER_EASE = 0.35;
  const capShoulder = (h, hl, hn) => {
    const short = (a) => Math.atan2(Math.sin(a), Math.cos(a)), d = short(h - hl), w = smooth01((Math.abs(d) - SHOULDER_MAX + SHOULDER_EASE) / SHOULDER_EASE); if (w <= 0) return h;
    let dn = short(hn - hl); if (d * dn < 0 && Math.abs(d - dn) > Math.PI) dn += Math.sign(d) * 2 * Math.PI;
    return hl + d + (dn - d) * w;
  };
  function caseDirAtS(s, k, sign) {
    const rest = restAng(s);
    if (isRound(s)) {
      let h = roundDir(s, sign);
      if (s < S_GROOVE_B + SHOULDER_R && caseState.beta > 0.001) h = capShoulder(h, restAng(S_GROOVE_B - 1e-4) - sign * caseState.beta, roundDir(S_GROOVE_B + SHOULDER_R + 0.002, sign));
      else if (s > S_GROOVE_F - SHOULDER_R && caseState.alpha > 0.001) h = capShoulder(h, restAng(S_GROOVE_F + 1e-4) + sign * (OPEN_DEG * Math.PI / 180 + caseState.alpha) * k, roundDir(S_GROOVE_F - SHOULDER_R - 0.002, sign));
      return h;
    }
    if (isFrontRim(s) || s >= S_BEND1 - 1e-6)
      return rest + sign * (OPEN_DEG * Math.PI / 180 + caseState.alpha) * k;
    return rest - sign * caseState.beta;
  }
  function caseDirAt(i, k, sign) { return caseDirAtS(caseMidS[i], k, sign); }
  const caseScaleAt = () => 1;
  const _mSi = new THREE.Matrix4(), _mR = new THREE.Matrix4(), _mS = new THREE.Matrix4();
  function writeCase(dirAt, scaleAt) {
    let prevA = 0, prevS = 1;
    for (let i = 0; i < caseBones.length; i++) {
      const b = caseBones[i];
      const a = dirAt(i), s = scaleAt(i);
      const L = i === 0 ? caseBoneS[0] : caseBoneS[i] - caseBoneS[i - 1];
      b.matrixAutoUpdate = false;
      b.matrix.makeTranslation(L, 0, 0)
        .multiply(_mSi.makeScale(1 / prevS, 1, 1))
        .multiply(_mR.makeRotationZ(a - prevA))
        .multiply(_mS.makeScale(s, 1, 1));
      b.matrixWorldNeedsUpdate = true;
      prevA = a; prevS = s;
    }
  }
  const _gv = new THREE.Vector3();
  function grooveY(bone) {
    caseBones[0].parent?.updateWorldMatrix(true, false);
    caseBones[0].updateMatrixWorld(true);
    caseFrame.updateWorldMatrix(true, false);
    bone.getWorldPosition(_gv);
    caseFrame.worldToLocal(_gv);
    return _gv.y;
  }
  let B_GB = 0, B_GF = 0, HINGE_R = 1;
  let pinRef = null, pinFrom = null;
  function poseCase(k, sign, f = 0.5, side = 'front') {
    if (side === 'back') {
      poseCase(1, sign, f);
      pinRef = frontFrameCase();
      const openHeading = pinRef[2];
      const flatHeading = Math.cos(openHeading) < 0
        ? (openHeading < 0 ? -Math.PI : Math.PI) : 0;
      pinRef[2] = flatHeading + (openHeading - flatHeading) * sweep(k);
      poseCase(k, sign, 1 - f);
      writeCase((i) => -caseDirAtS(S_END - caseMidS[i], k, sign), (i) => 1);
      [caseState.alpha, caseState.beta] = [caseState.beta, caseState.alpha];
      caseState.f = f;
      caseState.side = 'back';
      return;
    }
    caseState.side = 'front';
    const sw = sweep(k);
    caseState.f = f;
    caseState.tip = tipTarget(f) * sw;
    caseState.c = flatTarget(f) * sw;
    caseState.beta = 0; caseState.alpha = 0;
    const write = () => writeCase((i) => caseDirAt(i, k, sign), (i) => caseScaleAt(i, k));
    write();
    let yg0 = grooveY(caseBones[B_GF]);
    for (let i = B_GB; i < B_GF; i++) yg0 = Math.min(yg0, grooveY(caseBones[i]));
    if (yg0 < -1e-6) { caseState.beta = Math.asin(Math.min(1, -yg0 / HINGE_R)); write(); }
    const yg = grooveY(caseBones[B_GF]);
    caseState.alpha = yg > 1e-6 ? Math.asin(Math.min(1, yg / HINGE_R)) : 0;
    write();
  }
  function bindRestCase() {
    writeCase(() => 0, () => 1);
  }
  const caseMidS = caseBoneS.map((v, i) =>
    i < caseBoneS.length - 1 ? (v + caseBoneS[i + 1]) / 2 : v);

  function restAng(s) {
    let i = 0;
    while (i < CS.length - 2 && CS[i + 1].s < s) i++;
    const span = Math.max(1e-9, CS[i + 1].s - CS[i].s);
    const f = (s - CS[i].s) / span;
    const a0 = CS[i].ang; let a1 = CS[i + 1].ang;
    while (a1 - a0 > Math.PI) a1 -= 2 * Math.PI;
    while (a0 - a1 > Math.PI) a1 += 2 * Math.PI;
    return a0 + (a1 - a0) * f;
  }

  const OPEN_DEG = angle, PAGE_DEG = pageAngle;
  const nearestBone = (target) => caseBoneS.reduce((best, v, i) =>
    Math.abs(v - target) < Math.abs(caseBoneS[best] - target) ? i : best, 0);
  const B_BACK = nearestBone(S_BEND0), B_FRONT = nearestBone(S_BEND1);
  B_GB = nearestBone(S_GROOVE_B); B_GF = nearestBone(S_GROOVE_F);
  HINGE_R = LIP + BOARD_LEN;
  let openSign = -1;
  let foldOpenSep = S_BEND1 - S_BEND0;
  let tubeDepth = 0;
  {
    const _p = new THREE.Vector3(), _q = new THREE.Vector3();
    const poseK = (sg, k) => {
      poseCase(k, sg);
      caseBones[0].updateMatrixWorld(true);
    };
    const tipY = (sg) => {
      poseK(sg, 0.5);
      return caseBones[caseBones.length - 1].getWorldPosition(_p).y;
    };
    const up = tipY(1), dn = tipY(-1);
    openSign = up >= dn ? 1 : -1;
    poseK(openSign, 1);
    caseBones[B_BACK].getWorldPosition(_p);
    caseBones[B_FRONT].getWorldPosition(_q);
    foldOpenSep = Math.abs(_q.x - _p.x);
    poseK(openSign, 0);
    const jointX = caseBones[B_BACK].getWorldPosition(_p).x;
    let apexX = jointX;
    for (let i = B_BACK; i <= B_FRONT; i++) {
      const x = caseBones[i].getWorldPosition(_q).x;
      if (Math.abs(x - jointX) > Math.abs(apexX - jointX)) apexX = x;
    }
    tubeDepth = Math.max(0, Math.abs(apexX - jointX) - BOARD_TH);
    bindRestCase();
  }

  const ROWS = 2;
  const casePos = [], caseNor = [], caseUv = [], caseCoord = [];
  const caseCloth = [], caseTan = [], weave = (u, v, tx, ty, tz, w) => { caseCloth.push(u, v); caseTan.push(tx, ty, tz, w); };
  const idxOuter = [], idxInner = [], idxRim = [], idxInlay = [];
  const zAt = (j) => HALF_H - (2 * HALF_H) * (j / ROWS);
  const vAt = (j) => j / ROWS;

  const LINING_FIT = spec.liningFit === true;
  const U_LINING = (s) => LINING_FIT ? (1 - s / S_END)
    : 0.05 + 0.35 * (s / S_END);
  const V_LINING = (v) => LINING_FIT ? (1 - v) : v;
  const RIM_RATE = U_JOINT / (BOARD_LEN + LIP);
  const RIM_SPAN = 0.35;
  const U_RIM = (t) => {
    const p = ((t * RIM_RATE) % (2 * RIM_SPAN) + 2 * RIM_SPAN) % (2 * RIM_SPAN);
    return 0.05 + (p < RIM_SPAN ? p : 2 * RIM_SPAN - p);
  };
  const RIM_DU = BOARD_TH * RIM_RATE;
  const RIM_DV = BOARD_TH / (2 * HALF_H);

  const TI_HEAD = SQUARE_HT + (LINING_FIT ? 0.003 : 0);
  const TI_FORE = Math.max(BOARD_LEN * 2 / NB,
    SQUARE - GUTTER_IN + foldOpenSep / 2);
  const OUT_Z = [], IN_Z = [HALF_H, HALF_H - TI_HEAD, HALF_H * 0.45, 0,
    -HALF_H * 0.45, -(HALF_H - TI_HEAD), -HALF_H];
  for (let j = 0; j <= ROWS; j++) OUT_Z.push(zAt(j));
  const ON_BOARD = (s) => s < S_BEND0 || s > S_BEND1;
  const IS_TURNIN = (s, z) =>
    (ON_BOARD(s) && (s < TI_FORE || S_END - s < TI_FORE))
    || (HALF_H - Math.abs(z) < TI_HEAD);

  const T_JOINT = Math.min(BOARD_TH, 0.0003), T_SPINE = Math.min(BOARD_TH, 0.0008);
  const thickAt = (sv) => {
    const ease = (t) => { t = Math.min(1, Math.max(0, t)); return t * t * (3 - 2 * t); };
    if (sv <= S_BEND0) return BOARD_TH - (BOARD_TH - T_JOINT) * ease((sv - (S_BEND0 - BEVEL)) / BEVEL);
    if (sv >= S_BEND1) return BOARD_TH - (BOARD_TH - T_JOINT) * ease(((S_BEND1 + BEVEL) - sv) / BEVEL);
    if (sv < S_GROOVE_B) return T_JOINT + (T_SPINE - T_JOINT) * ease((sv - (S_GROOVE_B - 0.004)) / 0.004);
    if (sv > S_GROOVE_F) return T_JOINT + (T_SPINE - T_JOINT) * ease(((S_GROOVE_F + 0.004) - sv) / 0.004);
    return T_SPINE;
  };
  const SH_W = 0.22;
  const shoulderOff = (sv) => {
    if (sv < S_BEND0 - BEVEL || sv > S_BEND1 + BEVEL) return 0;
    if (sv < S_GROOVE_B || sv > S_GROOVE_F) return BOARD_TH;
    const u = (sv - S_GROOVE_B) / (S_GROOVE_F - S_GROOVE_B);
    return BOARD_TH * smooth01(1 - Math.min(u, 1 - u) / SH_W);
  };
  const innerAt = (sv) => Math.max(thickAt(sv), shoulderOff(sv));
  const outerAt = (sv) => {
    if (sv <= S_BEND0 || sv >= S_BEND1) return innerAt(sv) - thickAt(sv);
    const t = sv < S_GROOVE_B ? (sv - S_BEND0) / (S_GROOVE_B - S_BEND0) : sv > S_GROOVE_F ? (S_BEND1 - sv) / (S_BEND1 - S_GROOVE_F) : 1;
    return (BOARD_TH - T_JOINT) * (1 - t);
  };
  const slopeAt = ({ s: sv, wall }) => (wall ? -wall * 1.7 * (BOARD_TH - T_JOINT) / (S_GROOVE_B - S_BEND0) : sv > S_BEND0 - 1e-6 && sv < S_BEND1 + 1e-6 ? 0 : (outerAt(sv + 0.0001) - outerAt(sv - 0.0001)) / 0.0002);
  let OUTER_BASE = -1, OUT_MID = 0;
  (function outerStrip() {
    const NR = OUT_Z.length, base = casePos.length / 3;
    OUTER_BASE = base; for (let j = 1; j < NR; j++) if (Math.abs(OUT_Z[j]) < Math.abs(OUT_Z[OUT_MID])) OUT_MID = j;
    for (let i = 0; i < CM.length; i++)
      for (let j = 0; j < NR; j++) {
        const g = slopeAt(CM[i]), l = Math.hypot(g, 1);
        casePos.push(CM[i].s, outerAt(CM[i].s), OUT_Z[j]);
        caseNor.push(g / l, -1 / l, 0);
        caseUv.push(CM[i].u, (HALF_H - OUT_Z[j]) / (2 * HALF_H));
        weave(CM[i].s, -OUT_Z[j], 1 / l, g / l, 0, -1);
        caseCoord.push(CM[i].s);
      }
    for (let i = 0; i < CM.length - 1; i++)
      for (let j = 0; j < NR - 1 && CM[i].s < CM[i + 1].s; j++) {
        const a = base + i * NR + j, b = a + 1;
        const c = base + (i + 1) * NR + j, d = c + 1;
        idxOuter.push(a, b, c, b, d, c);
      }
  })();

  const mullTexture = (base) => kindOf('mull' + base, () => {
    const S = 256;
    const { c, ctx } = canvas2d(S, S);
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, S, S);
    const rnd = mulberry32(7);
    for (let i = 0; i < 5000; i++) {
      const g = 40 + rnd() * 70;
      ctx.fillStyle = `rgba(${g | 0},${(g * 0.78) | 0},${(g * 0.5) | 0},${0.05 + rnd() * 0.12})`;
      ctx.fillRect(rnd() * S, rnd() * S, 1 + rnd() * 3, 1);
    }
    const pitch = S / 10;
    for (let k = 0; k < 10; k++) {
      const o = k * pitch + pitch / 2;
      for (const [col, w, dy] of [['rgba(120,108,88,0.30)', 1.4, 0], ['rgba(224,214,192,0.28)', 0.8, 1.2]]) {
        ctx.strokeStyle = col; ctx.lineWidth = w;
        ctx.beginPath();
        for (let x = 0; x <= S; x += 4) {
          const y = o + dy + 0.9 * Math.sin((x / S) * Math.PI * 2 * 3 + k);
          if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.beginPath();
        for (let y = 0; y <= S; y += 4) {
          const x = o + dy + 0.9 * Math.sin((y / S) * Math.PI * 2 * 3 + k * 1.7);
          if (y === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    }
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.SRGBColorSpace;
    sharpen(t);
    return t;
  });
  const inlayMat = new THREE.MeshStandardNodeMaterial();
  inlayMat.map = mullTexture('#a3855f');
  inlayMat.roughness = 0.96;
  const mullMat = new THREE.MeshStandardNodeMaterial();
  mullMat.map = mullTexture('#e7e2d7');
  mullMat.roughness = 0.96;
  mullMat.side = THREE.DoubleSide;
  let INNER_BASE = -1;
  (function innerSurface() {
    const NR = IN_Z.length;
    const baseP = casePos.length / 3;
    INNER_BASE = baseP;
    for (let i = 0; i < CM.length; i++)
      for (let j = 0; j < NR; j++) {
        casePos.push(CM[i].s, innerAt(CM[i].s), IN_Z[j]);
        caseNor.push(0, 1, 0);
        caseUv.push(U_LINING(CM[i].s),
          V_LINING((HALF_H - IN_Z[j]) / (2 * HALF_H)));
        weave(CM[i].s, -IN_Z[j], 1, 0, 0, 1);
        caseCoord.push(CM[i].s);
      }
    const baseC = casePos.length / 3;
    for (let i = 0; i < CM.length; i++)
      for (let j = 0; j < NR; j++) {
        casePos.push(CM[i].s, innerAt(CM[i].s), IN_Z[j]);
        caseNor.push(0, 1, 0);
        caseUv.push(U_RIM(CM[i].s), (HALF_H - IN_Z[j]) / (2 * HALF_H));
        weave(CM[i].s, -IN_Z[j], 1, 0, 0, 1);
        caseCoord.push(CM[i].s);
      }
    const baseI = casePos.length / 3;
    for (let i = 0; i < CM.length; i++)
      for (let j = 0; j < NR; j++) {
        casePos.push(CM[i].s, innerAt(CM[i].s), IN_Z[j]);
        caseNor.push(0, 1, 0);
        caseUv.push(CM[i].s / 0.01, IN_Z[j] / 0.01);
        weave(CM[i].s, -IN_Z[j], 1, 0, 0, 1);
        caseCoord.push(CM[i].s);
      }
    for (let i = 0; i < CM.length - 1; i++)
      for (let j = 0; j < NR - 1 && CM[i].s < CM[i + 1].s; j++) {
        const sc = (CM[i].s + CM[i + 1].s) / 2;
        const zc = (IN_Z[j] + IN_Z[j + 1]) / 2;
        const turn = IS_TURNIN(sc, zc);
        const inlay = !turn && sc > S_GROOVE_B && sc < S_GROOVE_F;
        const b = turn ? baseC : inlay ? baseI : baseP;
        const a = b + i * NR + j, bb = a + 1;
        const c = b + (i + 1) * NR + j, dd = c + 1;
        (turn ? idxRim : inlay ? idxInlay : idxInner).push(a, c, bb, bb, c, dd);
      }
  })();

  function edgeBand(j) {
    const base = casePos.length / 3;
    const z = zAt(j), nz = j === 0 ? 1 : -1;
    for (let i = 0; i < CM.length; i++)
      for (const [q, y] of [[0, outerAt(CM[i].s)], [1, innerAt(CM[i].s)]]) {
        casePos.push(CM[i].s, y, z);
        caseNor.push(0, 0, nz);
        const off = (q === 0 ? 0 : (j === 0 ? -RIM_DV : RIM_DV));
        caseUv.push(U_RIM(CM[i].s), vAt(j) + off);
        weave(CM[i].s, y, 1, 0, 0, nz);
        caseCoord.push(CM[i].s);
      }
    for (let i = 0; i < CM.length - 1; i++) {
      if (CM[i].s === CM[i + 1].s) continue;
      const a = base + i * 2, b = a + 1, c = a + 2, d = a + 3;
      if (nz > 0) idxRim.push(a, c, b, b, c, d);
      else idxRim.push(a, b, c, b, d, c);
    }
  }
  const RIMS = casePos.length / 3;
  edgeBand(0);
  edgeBand(ROWS);
  const FORE = 10;
  function foreBand(i, outward) {
    const base = casePos.length / 3;
    const c = CS[i];
    for (let j = 0; j <= ROWS; j++)
      for (const y of [0, BOARD_TH]) {
        casePos.push(c.s, y, zAt(j));
        caseNor.push(outward, 0, 0);
        const u0 = 0.20 + (y === 0 ? 0 : outward * RIM_DU);
        caseUv.push(u0, vAt(j));
        weave(FORE + zAt(j), y, 0, 0, 1, -outward);
        caseCoord.push(c.s);
      }
    for (let j = 0; j < ROWS; j++) {
      const a = base + j * 2, b = a + 1, cc = a + 2, d = a + 3;
      if (outward > 0) idxRim.push(a, cc, b, b, cc, d);
      else idxRim.push(a, b, cc, b, d, cc);
    }
  }
  foreBand(0, -1);
  foreBand(CS.length - 1, 1);

  const caseGeo = new THREE.BufferGeometry();
  caseGeo.setAttribute('position', new THREE.Float32BufferAttribute(casePos, 3));
  const shoulderVerts = [[], []];
  {
    const NV = casePos.length / 3;
    for (let v = 0; v < NV; v++) {
      const sv = caseCoord[v]; if (sv === undefined) continue;
      if (sv <= S_BEND0 || sv >= S_BEND1) continue;
      const y1 = innerAt(sv) - thickAt(sv), y0 = casePos[v * 3 + 1];
      if (y1 <= y0 + 1e-7) continue;
      const outerFace = v >= OUTER_BASE && v < OUTER_BASE + CM.length * OUT_Z.length, rim = Math.abs(caseNor[v * 3 + 2]) === 1 && Math.abs(y0 - outerAt(sv)) < 1e-8;
      if (!outerFace && !rim) continue;
      const u = (sv - S_GROOVE_B) / (S_GROOVE_F - S_GROOVE_B);
      shoulderVerts[u < 0.5 ? 0 : 1].push([v, y0, y1]);
    }
  }
  let _shW = [-1, -1];
  function thinShoulders() {
    const wB = smooth01((caseState.beta - 0.005) / 0.04), wF = smooth01((caseState.alpha - 0.005) / 0.04);
    if (wB === _shW[0] && wF === _shW[1]) return;
    const pos = caseGeo.attributes.position;
    for (const [side, w] of [[0, wB], [1, wF]]) for (const [v, y0, y1] of shoulderVerts[side]) pos.setY(v, y0 + (y1 - y0) * w);
    pos.needsUpdate = true; _shW = [wB, wF];
  }
  caseGeo.setAttribute('normal', new THREE.Float32BufferAttribute(caseNor, 3));
  caseGeo.setAttribute('uv', new THREE.Float32BufferAttribute(caseUv, 2));
  caseGeo.setAttribute('cloth', new THREE.Float32BufferAttribute(caseCloth, 2));
  caseGeo.setAttribute('tangent', new THREE.Float32BufferAttribute(caseTan, 4));
  const plain = new Float32Array(casePos.length / 3).fill(1); for (const v of idxOuter) plain[v] = 0; for (let v = RIMS; v < plain.length; v++) plain[v] = 2;
  caseGeo.setAttribute('plain', new THREE.BufferAttribute(plain, 1));
  caseGeo.setIndex([...idxOuter, ...idxRim, ...idxInner, ...idxInlay]);
  if (trimMat === clothMat) caseGeo.addGroup(0, idxOuter.length + idxRim.length, 0); else { caseGeo.addGroup(0, idxOuter.length, 0); caseGeo.addGroup(idxOuter.length, idxRim.length, 2); }
  caseGeo.addGroup(idxOuter.length + idxRim.length, idxInner.length, 1);
  caseGeo.addGroup(idxOuter.length + idxRim.length + idxInner.length, idxInlay.length, 3);
  skinByCoord(caseGeo, caseCoord, caseBoneS);

  const caseMesh = bindSkinned(caseGeo, [clothMat, innerMat, trimMat, inlayMat],
                 caseBones, caseFrame);
  if (clothMat.userData.book) { caseMesh.userData.book = clothMat.userData.book; clothMat.userData.book.span?.set(S_END, HALF_H, S_BEND0, S_GROOVE_B); }
  caseMesh.name = 'case';
  const PAGE_R = HALF_T - BOARD_TH;
  const CLEAR = Math.min(0.0016, 0.3 * PAGE_R);
  const TH_FRAC = 0.32;
  const BLOCK_H = (PAGE_R - CLEAR) / (1 + 2 * TH_FRAC / N_LEAF);
  const PITCH = (BLOCK_H * 2) / N_LEAF, LEAF_TH = PITCH * TH_FRAC;
  const LEAF_W = BOARD_LEN - SQUARE + LIP, LEAF_H = HALF_H * 2 - 2 * SQUARE_HT;
  const R_CREASE = Math.max(LEAF_TH * 3, 0.0004);
  const R_BEND = Math.min(0.012, 0.3 * BLOCK_H + 0.002);
  const R_REACH = 0.5 * LEAF_W;
  const HANG_MIN = 3 * R_BEND;
  const FOLD_UP = Math.max(0.00015, 2 * LEAF_TH);
  const MULL_OVER = 0.00006, SHEET_LIFT = 4 * MULL_OVER;

  const pageFrame = frame(body, EX(), EZ(), EY().negate(),
    new THREE.Vector3(-(JOINT_X + GUTTER_IN), 0, -(HALF_T - BOARD_TH)));

  const DENSE = 160, DENSE_LEN = Math.min(0.040, 0.5 * LEAF_W), DS = DENSE_LEN / DENSE;
  const FINE = [], COARSE = [], THIRD = 3;
  for (let m = 0; m <= DENSE; m++) FINE.push(m * DS);
  for (let i = 1; i <= 24; i++) { const s = LEAF_W * (i / 24) ** 2; if (s > DENSE_LEN + 0.002) FINE.push(s); }
  for (let i = 0; i <= 26; i++) COARSE.push(LEAF_W * (i / 26) ** 2.2);
  const BENT = FINE.filter((_, m) => m > DENSE || m % THIRD === 0);
  const RIM = Math.min(0.0008, 0.01 * LEAF_W); for (const c of [FINE, BENT, COARSE]) c.splice(c.length - 1, 0, LEAF_W - RIM);

  const P = { x: 0, y: 0, phi0: 0, lead: 0, r: 1, rad: 0, dl: 0 };
  const shape = (n) => ({ x: new Float64Array(n), y: new Float64Array(n), h: new Float64Array(n) });
  /** The path `q` sampled at the columns. */
  function samplePath(q, cols, S) {
    const r = Math.max(1e-4, q.r), lead = q.lead;
    let d = q.rad - q.phi0; d = Math.atan2(Math.sin(d), Math.cos(d));
    const sg = Math.sign(d) || 1, ad = Math.abs(d), len = r * ad;
    const c0 = Math.cos(q.phi0), s0 = Math.sin(q.phi0), cr = Math.cos(q.rad), sr = Math.sin(q.rad);
    const cx = q.x + lead * c0 - sg * r * s0, cy = q.y + lead * s0 + sg * r * c0, ex = cx + sg * r * sr, ey = cy - sg * r * cr;
    for (let c = 0; c < cols.length; c++) {
      const s = cols[c];
      if (s <= lead) { S.x[c] = q.x + s * c0; S.y[c] = q.y + s * s0; S.h[c] = q.phi0; }
      else if (s < lead + len) { const ph = q.phi0 + sg * (s - lead) / r; S.x[c] = cx + sg * r * Math.sin(ph); S.y[c] = cy - sg * r * Math.cos(ph); S.h[c] = ph; }
      else { const t = s - lead - len; S.x[c] = ex + t * cr; S.y[c] = ey + t * sr; S.h[c] = q.phi0 + d; }
    }
  }
  /** A polyline [[x, y], ...] from the fold, sampled at the columns by its own length; straight on past its end. */
  function sampleChain(chain, cols, S) {
    const n = cols.length; let v = 1, acc = 0, seg = 0;
    const len = (i) => Math.hypot(chain[i][0] - chain[i - 1][0], chain[i][1] - chain[i - 1][1]);
    seg = len(1);
    for (let c = 0; c < n; c++) {
      while (v < chain.length - 1 && cols[c] > acc + seg) { acc += seg; v++; seg = len(v); }
      const a = chain[v - 1], b = chain[v], f = seg > 1e-12 ? (cols[c] - acc) / seg : 0;
      S.x[c] = a[0] + (b[0] - a[0]) * f; S.y[c] = a[1] + (b[1] - a[1]) * f;
    }
    for (let c = 0, was = 0; c < n; c++) {
      const a = Math.max(0, c - 1), b = Math.min(n - 1, c + 1); let h = Math.atan2(S.y[b] - S.y[a], S.x[b] - S.x[a]);
      if (c) h = was + (h - was - Math.round((h - was) / TAU) * TAU); S.h[c] = was = h;
    }
  }
  function between(A, B, cols, weight, C) {
    const n = cols.length, ds = cols; let a0 = 0, b0 = 0, turn = 0;
    { const d = B.h[n - 1] - A.h[n - 1]; turn = -Math.floor(d / TAU) * TAU; }
    C.x[0] = A.x[0] + (B.x[0] - A.x[0]) * weight(0); C.y[0] = A.y[0] + (B.y[0] - A.y[0]) * weight(0); C.h[0] = A.h[0] + (B.h[0] + turn - A.h[0]) * weight(0);
    for (let c = 1; c < n; c++) {
      const ax = A.x[c] - A.x[c - 1], ay = A.y[c] - A.y[c - 1], bx = B.x[c] - B.x[c - 1], by = B.y[c] - B.y[c - 1];
      const ha = near(Math.atan2(ay, ax), (A.h[c] + A.h[c - 1]) / 2), hb = near(Math.atan2(by, bx), (B.h[c] + B.h[c - 1]) / 2) + turn;
      const w = weight((ds[c] + ds[c - 1]) / (2 * LEAF_W)), h = ha + (hb - ha) * w, la = Math.hypot(ax, ay), l = la + (Math.hypot(bx, by) - la) * w;
      C.x[c] = C.x[c - 1] + l * Math.cos(h); C.y[c] = C.y[c - 1] + l * Math.sin(h);
      const wc = weight(ds[c] / LEAF_W); C.h[c] = A.h[c] + (B.h[c] + turn - A.h[c]) * wc;
    }
  }
  const near = (h, to) => h - Math.round((h - to) / TAU) * TAU;
  function flightWeight(p) {
    const W = p * p * (3 - 2 * p), room = W * (1 - W), lead = Math.sin(Math.PI / 2 * Math.cos(Math.PI * p)), sway = 0.32 * Math.sin(Math.PI * p);
    return (u) => W + 0.94 * room * (-lead * Math.cos(Math.PI * u) + sway * Math.cos(TAU * u));
  }

  const MARKS = [0.026, 0.039, 0.055, 0.074, 0.096, 0.15, 0.4, 0.97].map((u) => u * LEAF_W);
  /** Rows of samples for sheets over the same columns, as a texture: texel (column, row) = x, y, heading, light (recto and
   *  verso packed). The texel after the last column holds the leaf's number, how many slots high its cut edges are (less than 0:
   *  it goes over by itself), and the way to the fold after it (`neighbours`). */
  function sheetSet(cols, capacity, name, dense = 0, step = 1) {
    const n = cols.length, w = n + 1, data = new Float32Array(w * capacity * 4);
    const tex = new THREE.DataTexture(data, w, capacity, THREE.RGBAFormat, THREE.FloatType);
    tex.name = 'eidoverse/data/book-' + name;
    tex.minFilter = THREE.NearestFilter; tex.magFilter = THREE.NearestFilter; tex.generateMipmaps = false; tex.needsUpdate = true;
    const marks = MARKS.map((s) => { let c = 1; while (c < n - 1 && cols[c] < s) c++; return c; });
    return { cols, n, w, capacity, data, tex, dense, step, marks, used: 0, A: shape(n), B: shape(n), C: shape(n) };
  }
  const open = sheetSet(FINE, 8, 'open', DENSE, 8), fine = sheetSet(FINE, 8, 'fine', DENSE, 8), bent = sheetSet(BENT, N_LEAF, 'bent', Math.floor(DENSE / THIRD), 3), coarse = sheetSet(COARSE, N_LEAF, 'coarse'), sets = [open, fine, bent, coarse];
  const LIT = 1023 + 0.998;
  const drawnIn = new Array(N_LEAF).fill(null), drawnRow = new Int32Array(N_LEAF).fill(-1);
  function writeRow(set, S, leaf) {
    const row = set.used++, d = set.data; let o = row * set.w * 4;
    for (let c = 0; c < set.n; c++, o += 4) { d[o] = S.x[c]; d[o + 1] = S.y[c]; d[o + 2] = S.h[c]; d[o + 3] = LIT; }
    d[o] = leaf; d[o + 1] = 1; drawnIn[leaf] = set; drawnRow[leaf] = row;
    return row;
  }
  /** How far sheet i is from sheet j at the m-th mark. */
  function apart(i, j, m) {
    const set = drawnIn[i], o = (drawnRow[i] * set.w + set.marks[m]) * 4, x = set.data[o], y = set.data[o + 1], to = drawnIn[j], d = to.data, o0 = drawnRow[j] * to.w * 4, c = to.marks[m]; let best = Infinity;
    for (let q = Math.max(1, c - 2); q <= Math.min(to.n - 1, c + 3); q++) {
      const p = o0 + q * 4, ax = d[p - 4], ay = d[p - 3], bx = d[p] - ax, by = d[p + 1] - ay, t = Math.min(1, Math.max(0, ((x - ax) * bx + (y - ay) * by) / (bx * bx + by * by || 1)));
      best = Math.min(best, Math.hypot(x - ax - bx * t, y - ay - by * t));
    }
    return best;
  }
  const endOf = (i) => (drawnRow[i] * drawnIn[i].w + drawnIn[i].n) * 4;
  /** What a sheet's row can only say once its neighbours have theirs. The folds lie further apart than paper is thick, so each face ends in
   *  a foot, a little over half way to the next fold: without it one looks down between two pages, all along the gutter, at the light cloth
   *  under them. And a sheet that goes over in a clump with the one before it (`clings`) stands up to a few slots away from it, as their
   *  folds do: the cut edges of both reach across. */
  function neighbours(i, clings, alone) {
    const a = Math.max(0, i - 1), b = Math.min(N_LEAF - 1, i + 1), A = drawnIn[a].data, B = drawnIn[b].data, oa = drawnRow[a] * drawnIn[a].w * 4, ob = drawnRow[b] * drawnIn[b].w * 4, d = drawnIn[i].data, e = endOf(i), k = 0.6 / Math.max(1, b - a);
    d[e + 2] = (B[ob] - A[oa]) * k; d[e + 3] = (B[ob + 1] - A[oa + 1]) * k;
    if (alone) d[e + 1] = -1;
    if (!clings) return; let high = 1;
    for (let m = 0; m < MARKS.length; m++) high = Math.max(high, 1.1 * apart(i, i - 1, m) / (2 * wallAt(MARKS[m])));
    for (const q of [i - 1, i]) { const D = drawnIn[q].data, o = endOf(q) + 1; D[o] = Math.max(D[o], high); }
  }
  /** The cut edges of a sheet in a pile reach up to those of the sheet on it: by the fold sheets part a little, and one would see into the block. */
  function shut(i, on) {
    let high = 1; for (let m = 0; m < MARKS.length; m++) high = Math.max(high, 1.1 * apart(i, on, m) / wallAt(MARKS[m]) - 1);
    const D = drawnIn[i].data, o = endOf(i) + 1; if (high > D[o]) D[o] = high;
  }

  const FAN = 1.2;
  const hAt = (x) => LEAF_TH + (PITCH * 0.48 - LEAF_TH) * (x / LEAF_W) ** 2;
  const FOLD_SLOT = (S_GROOVE_F - S_GROOVE_B) * Math.min(1, 1.6 * BLOCK_H * 2 / (S_GROOVE_F - S_GROOVE_B)) / N_LEAF;
  const wallAt = (x) => PITCH * 0.68 + Math.max(0, FOLD_SLOT - 0.68 * PITCH) * (1 - smooth01(x / (1.5 * R_BEND))) + x * FAN * Math.PI / 180 / (2 * Math.max(1, N_LEAF - 1));
  const BOUND = new THREE.Sphere(new THREE.Vector3(), 1.8 * Math.max(BOARD_LEN, HALF_H * 2) + 2 * HALF_T);
  function surface(cols, build, instanced) {
    const pos = [], nor = [], uv = [], col = [], idx = [], groups = [];
    build((x, y, z, nx, ny, nz, u, v, c) => { pos.push(x, y, z); nor.push(nx, ny, nz); uv.push(u, v); col.push(c); return pos.length / 3 - 1; }, idx, groups, cols);
    const g = instanced ? new THREE.InstancedBufferGeometry() : new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setAttribute('col', new THREE.Float32BufferAttribute(col, 1));
    g.setIndex(idx); for (const [s, c, m] of groups) g.addGroup(s, c, m);
    g.boundingSphere = BOUND.clone();
    return g;
  }
  const Z0 = -LEAF_H / 2, Z1 = LEAF_H / 2;
  const facesOf = (put, idx, groups, cols) => {
    for (const sg of [1, -1]) {
      const from = idx.length; let a = put(-1, 0, Z0, 0, sg, 0, 0.5, 1, 0), b = put(-1, 0, Z1, 0, sg, 0, 0.5, 0, 0);
      cols.forEach((s, c) => {
        const u = 0.5 + sg * 0.5 * s / LEAF_W, p = put(s, sg * hAt(s), Z0, 0, sg, 0, u, 1, c), q = put(s, sg * hAt(s), Z1, 0, sg, 0, u, 0, c);
        if (sg > 0) idx.push(a, b, p, b, q, p); else idx.push(a, p, b, b, p, q); a = p; b = q;
      });
      groups.push([from, idx.length - from, sg > 0 ? 0 : 1]);
    }
  };
  const wallsOf = (put, idx, groups, cols) => {
    for (const [z, nz] of [[Z0, -1], [Z1, 1]]) {
      let a = -1, b = -1;
      cols.forEach((s, c) => { const p = put(s, wallAt(s), z, 0, 0, nz, s / LEAF_W, 1, c), q = put(s, -wallAt(s), z, 0, 0, nz, s / LEAF_W, 0, c); if (c) { if (nz > 0) idx.push(a, b, p, b, q, p); else idx.push(a, p, b, b, p, q); } a = p; b = q; });
    }
    const s = LEAF_W, c = cols.length - 1, rim = (v, y, col) => [put(cols[col], y, Z0, 1, 0, 0, 0, v, col), put(cols[col], y, Z1, 1, 0, 0, 1, v, col)], h = wallAt(s), lid = 0.9 * hAt(s);
    const [p, r] = rim(1, h, c), [q, t] = rim(0, -h, c), [a1, b1] = rim(0.8, lid, c), [a2, b2] = rim(0.8, lid, c - 1), [e1, f1] = rim(0.2, -lid, c), [e2, f2] = rim(0.2, -lid, c - 1);
    idx.push(p, r, q, q, r, t, a2, b2, a1, a1, b2, b1, e1, f1, e2, e2, f1, f2);
  };

  const T = tsl;
  /** Position, normal and light of a sheet from its row. Everything read from the texture is read in the vertex stage. */
  const sheetNodes = (key, row) => kindOf('sheet-' + key, () => {
    const grid = ownValue(T, 'grid', 'vec3'), at = (c) => ownTexture(T, 'rows', T.vec2(c.add(0.5).div(grid.x), row().add(0.5).div(grid.y)));
    const smp = at(T.attribute('col', 'float')).toVar(), end = at(grid.z), leaf = T.varying(end.x), turn = T.varying(smp.z);
    const light = T.varying(T.select(T.normalGeometry.y.greaterThan(0), T.floor(smp.w).div(1023), T.fract(smp.w).div(0.998)));
    const positionNode = T.Fn(() => { const p = T.positionGeometry, up = T.normalGeometry.y, off = p.y.mul(T.select(up.abs().greaterThan(0.5), 1, end.y.abs())).toVar(), c = T.cos(smp.z).toVar(), s = T.sin(smp.z).toVar(); return T.vec3(T.select(p.x.lessThan(0), smp.xy.sub(end.zw.mul(up)), T.vec2(smp.x.sub(off.mul(s)), smp.y.add(off.mul(c)))), p.z); })();
    const normalNode = T.Fn(() => { const n = T.varying(T.normalGeometry), c = T.cos(turn).toVar(), s = T.sin(turn).toVar(); return T.transformNormalToView(T.vec3(n.x.mul(c).sub(n.y.mul(s)), n.x.mul(s).add(n.y.mul(c)), n.z)); })();
    const thinNormal = T.Fn(() => { const f = T.transformNormalToView(T.vec3(T.sin(turn).negate(), T.cos(turn), 0)).toVar(); return T.mix(normalNode, f.mul(T.sign(f.dot(T.positionViewDirection))), T.varying(T.step(end.y, 0))); })();
    return { positionNode, normalNode, thinNormal, light, leaf };
  });
  const piled = () => sheetNodes('piled', () => T.attribute('row', 'float')), single = () => sheetNodes('single', () => ownValue(T, 'row', 'float'));
  const ownOf = (set) => ({ rows: set.tex, grid: new THREE.Vector3(set.w, set.capacity, set.n), row: 0, edge: edgeMat.map ?? WHITE, tint: edgeMat.color, leaves: N_LEAF });
  const sheetMaterial = (base, nodes) => {
    const m = new THREE.MeshStandardNodeMaterial();
    m.roughness = base?.roughness ?? 0.9; m.side = THREE.FrontSide;
    if (base?.color) m.color.copy(base.color);
    m.positionNode = nodes.positionNode; m.normalNode = nodes.normalNode;
    return m;
  };
  const WHITE = kindOf('white', () => { const t = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1); return Object.assign(t, { colorSpace: THREE.SRGBColorSpace, magFilter: THREE.LinearFilter, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, needsUpdate: true }); });
  function edgeMaterial(whole = false) {
    const m = whole ? new THREE.MeshStandardNodeMaterial() : sheetMaterial(edgeMat, piled()), upright = !!spec.edgesUpright;
    if (whole) m.roughness = edgeMat.roughness; else m.normalNode = piled().thinNormal;
    m.side = THREE.DoubleSide;
    m.colorNode = kindOf(`edge-${upright}-${whole}`, () => {
      const q = T.uv(), leaves = ownValue(T, 'leaves', 'float'), run = whole ? q.y.mul(leaves).toVar() : piled().leaf.add(0.5).floor().add(q.y.clamp(0, 0.9999)).toVar(), slot = run.floor(), v = whole ? run.fract() : q.y;
      const across = T.fwidth(whole ? run : q.y), close = T.float(1).sub(T.smoothstep(0.18, 0.62, across));
      const line = T.smoothstep(0.30, 0.48, v.sub(0.5).abs()).mul(close).mul(0.42), over = run.div(leaves);
      const layer = (n, deep) => {
        const at = slot.add(0.5).div(n), own = T.fract(T.sin(at.floor().add(n).mul(12.9898)).mul(43758.5453)), wave = T.sin(q.x.mul(2 + n / 4).add(own.mul(6.28))).mul(0.3).add(0.7);
        return own.sub(0.5).mul(deep).mul(wave).mul(T.float(1).sub(T.smoothstep(0.5, 1.6, across.div(n))));
      };
      const px = across.div(16), seam = T.smoothstep(T.float(0.5).sub(T.max(px, 0.05)), 0.5, run.div(16).fract().sub(0.5).abs()).mul(T.float(1).sub(T.smoothstep(0.12, 0.5, px))).mul(0.13);
      const tone = layer(1, 0.10).add(layer(5, 0.07)).add(layer(16, 0.09)).sub(seam);
      return ownTexture(T, 'edge', upright ? T.vec2(over, q.x) : T.vec2(q.x, over)).mul(T.vec4(ownValue(T, 'tint', 'color'), 1)).mul(T.float(1).add(tone).sub(line));
    });
    return m;
  }
  function paperMaterial(nodes) { const m = sheetMaterial(spreadMat, nodes); m.map = WHITE; m.aoNode = nodes.light; return m; }
  const noRay = () => {};
  const sheetMesh = (geo, mat, name, book = null) => {
    const m = new THREE.Mesh(geo, mat); m.name = name; m.raycast = noRay; m.userData.noSupportCheck = true; if (book) m.userData.book = book;
    pageFrame.add(m); return m;
  };
  /** All sheets of a set that nobody reads: plain paper and their edges, one draw each. */
  function sheetDraws(set, name) {
    const out = {};
    for (const [what, build] of [['faces', facesOf], ['walls', wallsOf]]) {
      const g = surface(set.cols, build, true); g.clearGroups();
      const rows = new THREE.InstancedBufferAttribute(new Float32Array(set.capacity), 1); rows.setUsage(THREE.DynamicDrawUsage); g.setAttribute('row', rows); g.instanceCount = 0;
      const m = what === 'faces' ? paperMaterial(piled()) : edgeMaterial(), mesh = sheetMesh(g, m, `book_${name}_${what}`, ownOf(set));
      if (what === 'faces') onPageFace(m, null); else mesh.renderOrder = -1;
      out[what] = { mesh, mat: m, rows, n: 0 };
    }
    return out;
  }
  const draws = sets.map((set) => sheetDraws(set, set.tex.name.split('-').pop()));
  const show = (d, row) => { d.rows.array[d.n++] = row; };
  const oneFace = (want) => surface(FINE, (put, idx, groups, cols) => { const all = [], g = []; facesOf(put, all, g, cols); const [s, n] = g[want]; for (let q = s; q < s + n; q++) idx.push(all[q]); }, false);
  const rectoGeo = oneFace(0), versoGeo = oneFace(1), pages = [];
  for (let w = 0; w < 4; w++) {
    const recto = paperMaterial(single()), verso = paperMaterial(single()), book = ownOf(open);
    const faces = [sheetMesh(rectoGeo, recto, `book_recto_${w}`, book), sheetMesh(versoGeo, verso, `book_verso_${w}`, book)]; for (const f of faces) f.visible = false;
    pages.push({ faces, set row(r) { book.row = r; }, recto, verso, leaf: -1, art: [undefined, undefined] });
  }

  const clothPts = [], clothNrm = [], _cp = new THREE.Vector3();
  function refreshCloth() {
    pageFrame.updateMatrixWorld(true);
    clothPts.length = clothNrm.length = 0;
    for (let i = B_BACK; i <= B_FRONT; i++) { pageFrame.worldToLocal(caseBones[i].getWorldPosition(_cp)); clothPts.push(_cp.x, _cp.y); }
    const n = clothPts.length / 2;
    for (let j = 0; j < n; j++) {
      const a = Math.max(0, j - 1), b = Math.min(n - 1, j + 1), dx = clothPts[b * 2] - clothPts[a * 2], dy = clothPts[b * 2 + 1] - clothPts[a * 2 + 1], L = Math.hypot(dx, dy) || 1;
      clothNrm.push(dy / L, -dx / L);
    }
  }
  const _fv = new THREE.Vector3();
  const faceCache = (first, stride, mid) => {
    const seen = new Int32Array(CS.length).fill(-1), xy = new Float32Array(CS.length * 2);
    return (i, out) => {
      if (seen[i] !== faceStamp) {
        caseMesh.getVertexPosition(first + AT[i] * stride + mid, _fv); caseMesh.localToWorld(_fv); pageFrame.worldToLocal(_fv);
        xy[i * 2] = _fv.x; xy[i * 2 + 1] = _fv.y; seen[i] = faceStamp;
      }
      out.x = xy[i * 2]; out.y = xy[i * 2 + 1]; return out;
    };
  };
  let faceStamp = 0;
  const facePt = faceCache(INNER_BASE, IN_Z.length, 3), outerPt = faceCache(OUTER_BASE, OUT_Z.length, OUT_MID);
  function refreshSkin() {
    caseMesh.updateMatrixWorld(true);
    caseMesh.skeleton.update();
    faceStamp++;
  }
  /** The cloth's inner face at arc length s, `off` into the block; the normal is blended between bones. */
  const _sp = { x: 0, y: 0, ang: 0 };
  function caseInnerAt(s, off) {
    s = Math.min(S_BEND1, Math.max(S_BEND0, s));
    let j = B_BACK; while (j < B_FRONT - 1 && caseBoneS[j + 1] < s) j++;
    const s0 = caseBoneS[j], t = Math.min(1, Math.max(0, (s - s0) / Math.max(1e-9, caseBoneS[j + 1] - s0))), a = (j - B_BACK) * 2, b = a + 2;
    let nx = clothNrm[a] + (clothNrm[b] - clothNrm[a]) * t, ny = clothNrm[a + 1] + (clothNrm[b + 1] - clothNrm[a + 1]) * t;
    const L = Math.hypot(nx, ny) || 1; nx /= L; ny /= L;
    _sp.x = clothPts[a] + (clothPts[b] - clothPts[a]) * t + nx * off; _sp.y = clothPts[a + 1] + (clothPts[b + 1] - clothPts[a + 1]) * t + ny * off; _sp.ang = Math.atan2(ny, nx);
    return _sp;
  }
  const FOLD_SPAN = Math.min(1, 1.6 * BLOCK_H * 2 / (S_GROOVE_F - S_GROOVE_B));
  const foldS = (u) => S_GROOVE_B + (S_GROOVE_F - S_GROOVE_B) * (0.5 + (Math.min(1, Math.max(0, u)) - 0.5) * FOLD_SPAN);
  const spineAt = (u) => { const s = foldS(u); return caseInnerAt(s, innerAt(s) + 0.5 * LEAF_TH + FOLD_UP); };
  const ARCH_DEG = 126;
  let thetaD = 1.7;
  const arch = { w: 0, ax: 0, ay: 0, bx: 0, by: 0, th: 0 };
  function archSet(w) {
    arch.w = w; if (w <= 0) return;
    const A = spineAt(0), ax = A.x, ay = A.y, B = spineAt(1), bx = B.x, by = B.y;
    const L = (S_GROOVE_F - S_GROOVE_B) * FOLD_SPAN, thA = ARCH_DEG * Math.PI / 180 * FOLD_SPAN, cA = L * Math.sin(thA / 2) / (thA / 2);
    let cx = bx - ax, cy = by - ay; const d = Math.hypot(cx, cy) || 1; cx /= d; cy /= d;
    const mx = (ax + bx) / 2, my = (ay + by) / 2, half = (d + (cA - d) * w) / 2;
    arch.ax = mx - cx * half; arch.ay = my - cy * half; arch.bx = mx + cx * half; arch.by = my + cy * half;
    arch.th = -thetaD + (thA + thetaD) * w;
  }
  const _fd = { x: 0, y: 0 };
  function archAt(u) {
    const { ax, ay, bx, by, th } = arch; let cx = bx - ax, cy = by - ay; const d = Math.hypot(cx, cy) || 1; cx /= d; cy /= d;
    const nx = cy, ny = -cx, mx = (ax + bx) / 2, my = (ay + by) / 2;
    if (Math.abs(th) < 1e-3) { _fd.x = mx + cx * d * (u - 0.5); _fd.y = my + cy * d * (u - 0.5); return _fd; }
    const R = d / (2 * Math.sin(th / 2)), b = -th / 2 + th * u, run = R * Math.sin(b), out = R * (Math.cos(b) - Math.cos(th / 2));
    _fd.x = mx + cx * run + nx * out; _fd.y = my + cy * run + ny * out; return _fd;
  }
  const _sm = { x: 0, y: 0 }, _a = { x: 0, y: 0 }, _b = { x: 0, y: 0 }, _oa = { x: 0, y: 0 }, _ob = { x: 0, y: 0 };
  const DENTS = [[I_GROOVE_B + 1, I_GROOVE_B + 5], [I_GROOVE_F0 - 6, I_GROOVE_F0]], bulge = [0, 0]; let bulgeStamp = -1;
  /** For each end, 0 where the lining lies behind the chord across its dent, 1 where it bulges past it. */
  function bulges() {
    if (bulgeStamp === faceStamp) return bulge; bulgeStamp = faceStamp;
    DENTS.forEach(([iA, iB], e) => {
      facePt(iA, _a); facePt(iB, _b); outerPt(iA, _oa); outerPt(iB, _ob);
      let nx = _a.y - _b.y, ny = _b.x - _a.x; const L = Math.hypot(nx, ny) || 1, to = nx * (_a.x - _oa.x + _b.x - _ob.x) + ny * (_a.y - _oa.y + _b.y - _ob.y) < 0 ? -1 / L : 1 / L; nx *= to; ny *= to;
      let most = 0; for (let i = iA + 1; i < iB; i++) { facePt(i, _ob); most = Math.max(most, (_ob.x - _a.x) * nx + (_ob.y - _a.y) * ny); }
      bulge[e] = smooth01(most / 0.0003);
    });
    return bulge;
  }
  /** The point between samples iA and iB of the lining at arc length s, off the wall by the folds' clearance. */
  function overLining(iA, iB, s, out) {
    const t = Math.min(1, Math.max(0, (s - CS[iA].s) / Math.max(1e-9, CS[iB].s - CS[iA].s)));
    facePt(iA, _a); facePt(iB, _b); outerPt(iA, _oa); outerPt(iB, _ob);
    const nx = (_a.x - _oa.x) * (1 - t) + (_b.x - _ob.x) * t, ny = (_a.y - _oa.y) * (1 - t) + (_b.y - _ob.y) * t, k = (FOLD_UP + 0.5 * LEAF_TH) / (Math.hypot(nx, ny) || 1);
    out.x = _a.x + (_b.x - _a.x) * t + nx * k; out.y = _a.y + (_b.y - _a.y) * t + ny * k; return out;
  }
  const _ch = { x: 0, y: 0 };
  function spineMesh(u) {
    const s = foldS(u); let i = I_GROOVE_B + 1; while (i < I_GROOVE_F0 - 1 && CS[i + 1].s < s) i++;
    overLining(i, i + 1, s, _sm); const e = i < DENTS[0][1] ? 0 : i >= DENTS[1][0] ? 1 : -1; if (e < 0) return _sm;
    const w = bulges()[e]; if (w < 1) { overLining(...DENTS[e], s, _ch); _sm.x = _ch.x + (_sm.x - _ch.x) * w; _sm.y = _ch.y + (_sm.y - _ch.y) * w; }
    return _sm;
  }
  const _fo = { x: 0, y: 0 };
  function foldAt(u) {
    const q = spineMesh(u); _fo.x = q.x; _fo.y = q.y;
    if (arch.w > 0) { const a = archAt(u); _fo.x += (a.x - _fo.x) * arch.w; _fo.y += (a.y - _fo.y) * arch.w; }
    return _fo;
  }

  const MULL_LIP = 6, MULL_STRIP = 40, MULL_PTS = 2 * (MULL_LIP + 1) + MULL_STRIP + 1;
  const mullGeo = new THREE.BufferGeometry(), _mp = new Float32Array(MULL_PTS * 2), _strip = new Float32Array((MULL_STRIP + 1) * 2);
  {
    const idx = []; for (let q = 0; q < MULL_PTS - 1; q++) { const a = q * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    for (const [name, size] of [['position', 3], ['normal', 3], ['uv', 2]]) { const at = new THREE.BufferAttribute(new Float32Array(MULL_PTS * 2 * size), size); at.setUsage(THREE.DynamicDrawUsage); mullGeo.setAttribute(name, at); }
    mullGeo.setIndex(idx); mullGeo.boundingSphere = BOUND.clone();
  }
  const mull = sheetMesh(mullGeo, mullMat, 'mull');
  const BAND_R = Math.min(0.0009, 0.15 * SQUARE_HT), BAND_N = 7, bandGeo = new THREE.BufferGeometry(), _spine = new Float32Array((MULL_STRIP + 1) * 4);
  {
    const n = (MULL_STRIP + 1) * BAND_N * 2, idx = [];
    for (const [name, size] of [['position', 3], ['normal', 3], ['uv', 2]]) { const at = new THREE.BufferAttribute(new Float32Array(n * size), size); at.setUsage(THREE.DynamicDrawUsage); bandGeo.setAttribute(name, at); }
    for (let e = 0; e < 2; e++) for (let i = 0; i < MULL_STRIP; i++) for (let q = 0; q < BAND_N - 1; q++) { const a = (e * (MULL_STRIP + 1) + i) * BAND_N + q, b = a + 1, c = a + BAND_N, d = c + 1; if (e) idx.push(a, c, b, b, c, d); else idx.push(a, b, c, b, d, c); }
    bandGeo.setIndex(idx); bandGeo.boundingSphere = BOUND.clone();
  }
  const [one, two] = (spec.bandColors || ['#efe6cf', '#8a1420']).map((c) => new THREE.Color(c)), bandOwn = { one, two };
  /** Silk, wound side by side; the stripes blur into one tone where a pixel holds several. */
  function bandMaterial() {
    const m = new THREE.MeshStandardNodeMaterial(); m.roughness = 0.62; m.side = THREE.DoubleSide;
    m.colorNode = kindOf('band', () => {
      const run = T.uv().x, w = T.fwidth(run), wave = T.sin(run.mul(TAU)).mul(1.8).clamp(-1, 1).mul(0.5).add(0.5), fade = T.smoothstep(0.25, 0.8, w);
      return T.vec4(T.mix(ownValue(T, 'one', 'color'), ownValue(T, 'two', 'color'), T.mix(wave, T.float(0.5), fade)).mul(T.mix(T.sin(run.mul(TAU * 4)).mul(0.10).add(0.94), T.float(0.94), T.smoothstep(0.06, 0.2, w))), 1);
    });
    return m;
  }
  const bandMat = bandMaterial();
  sheetMesh(bandGeo, bandMat, 'headbands', bandOwn);
  function poseBands() {
    const pos = bandGeo.attributes.position, nor = bandGeo.attributes.normal, uv = bandGeo.attributes.uv; let run = 0;
    for (let i = 0; i <= MULL_STRIP; i++) {
      const x = _spine[i * 4], y = _spine[i * 4 + 1], nx = _spine[i * 4 + 2], ny = _spine[i * 4 + 3]; if (i) run += Math.hypot(x - _spine[i * 4 - 4], y - _spine[i * 4 - 3]);
      for (let e = 0; e < 2; e++) for (let q = 0; q < BAND_N; q++) {
        const a = -0.35 + (Math.PI + 0.7) * q / (BAND_N - 1), c = Math.cos(a), s = Math.sin(a) * (e ? 1 : -1), k = (e * (MULL_STRIP + 1) + i) * BAND_N + q, in_ = 0.6 * BAND_R + BAND_R * c;
        pos.setXYZ(k, x + nx * in_, y + ny * in_, (e ? Z1 : Z0) + BAND_R * s); nor.setXYZ(k, nx * c, ny * c, s); uv.setXY(k, run / 0.0013, q / (BAND_N - 1));
      }
    }
    pos.needsUpdate = nor.needsUpdate = uv.needsUpdate = true;
  }
  const _fa = { x: 0, y: 0 }, _fg = { x: 0, y: 0 };
  function flange(iJoint, iGroove, refX, refY) {
    facePt(iJoint, _fa); facePt(iGroove, _fg);
    let nx = -(_fg.y - _fa.y), ny = _fg.x - _fa.x; const L = Math.hypot(nx, ny) || 1; nx /= L; ny /= L;
    if (nx * (_fa.x - refX) + ny * (_fa.y - refY) < 0) { nx = -nx; ny = -ny; }
    return [_fa.x + nx * MULL_OVER, _fa.y + ny * MULL_OVER, _fg.x + nx * MULL_OVER, _fg.y + ny * MULL_OVER];
  }
  function poseMull(uOpen) {
    const back = FOLD_UP + 0.5 * LEAF_TH - MULL_OVER, end = Math.min(back, 1.2 * LEAF_TH), e = 0.004;
    for (let i = 0; i <= MULL_STRIP; i++) {
      const u = i / MULL_STRIP, f = foldAt(u), x = f.x, y = f.y, p = foldAt(Math.min(1, u + e)), x1 = p.x, y1 = p.y, q = foldAt(Math.max(0, u - e));
      let nx = y1 - q.y, ny = -(x1 - q.x); const L = Math.hypot(nx, ny) || 1; nx /= L; ny /= L;
      _spine[i * 4] = x; _spine[i * 4 + 1] = y; _spine[i * 4 + 2] = nx; _spine[i * 4 + 3] = ny;
      const bk = end + (back - end) * Math.min(smooth01(Math.min(u, 1 - u) / 0.05), smooth01(Math.abs(u - uOpen) / 0.05));
      _strip[i * 2] = x - nx * bk; _strip[i * 2 + 1] = y - ny * bk;
    }
    let n = 0; const put = (x, y) => { _mp[n * 2] = x; _mp[n * 2 + 1] = y; n++; }, two = (a, b, c, t) => (t <= 0.5 ? put(a[0] + (b[0] - a[0]) * t * 2, a[1] + (b[1] - a[1]) * t * 2) : put(b[0] + (c[0] - b[0]) * (t * 2 - 1), b[1] + (c[1] - b[1]) * (t * 2 - 1)));
    const B = flange(I_GROOVE_B, I_GROOVE_B + 1, clothPts[0], clothPts[1]), F = flange(I_GROOVE_F1, I_GROOVE_F0, clothPts[clothPts.length - 2], clothPts[clothPts.length - 1]), last = MULL_STRIP * 2;
    for (let i = 0; i <= MULL_LIP; i++) two([B[0], B[1]], [B[2], B[3]], [_strip[0], _strip[1]], i / MULL_LIP);
    for (let i = 0; i <= MULL_STRIP; i++) put(_strip[i * 2], _strip[i * 2 + 1]);
    for (let i = 0; i <= MULL_LIP; i++) two([_strip[last], _strip[last + 1]], [F[2], F[3]], [F[0], F[1]], i / MULL_LIP);
    const pos = mullGeo.attributes.position, nor = mullGeo.attributes.normal, uv = mullGeo.attributes.uv; let arc = 0;
    for (let q = 0; q < MULL_PTS; q++) {
      const x = _mp[q * 2], y = _mp[q * 2 + 1], a = Math.max(0, q - 1) * 2, b = Math.min(MULL_PTS - 1, q + 1) * 2; let tx = _mp[b] - _mp[a], ty = _mp[b + 1] - _mp[a + 1]; const L = Math.hypot(tx, ty) || 1;
      if (q) arc += Math.hypot(x - _mp[q * 2 - 2], y - _mp[q * 2 - 1]);
      for (let j = 0; j < 2; j++) { pos.setXYZ(q * 2 + j, x, y, j ? Z1 : Z0); nor.setXYZ(q * 2 + j, ty / L, -tx / L, 0); uv.setXY(q * 2 + j, arc / 0.01, j * LEAF_H / 0.01); }
    }
    pos.needsUpdate = nor.needsUpdate = uv.needsUpdate = true;
  }

  const split = openAt;
  const restingFan = (i) => FAN * (N_LEAF - 1 - i) / Math.max(1, N_LEAF - 1 - split);
  const turnedFan = (i) => PAGE_DEG - FAN * i / Math.max(1, N_LEAF - 1);
  const _pj = new THREE.Vector3(), _pt = new THREE.Vector3();
  const boardAng = (joint, end) => { pageFrame.worldToLocal(caseBones[joint].getWorldPosition(_pj)); pageFrame.worldToLocal(caseBones[end].getWorldPosition(_pt)); return Math.atan2(_pt.y - _pj.y, _pt.x - _pj.x); };
  let headGap = 0;

  const SPINE_E = Math.min(0.0015, 0.12 * BLOCK_H) / ((S_GROOVE_F - S_GROOVE_B) * FOLD_SPAN);
  function place(i, rad, layer, nx, ny, jx, jy, dlMin) {
    const u = (N_LEAF - 0.5 - i) / N_LEAF, e = SPINE_E, f = foldAt(u), px = f.x, py = f.y;
    const p1 = foldAt(Math.min(1, u + e)), x1 = p1.x, y1 = p1.y, p0 = foldAt(Math.max(0, u - e)), spineAng = Math.atan2(-(x1 - p0.x), y1 - p0.y);
    const d = (px - jx) * nx + (py - jy) * ny - layer, up = Math.sign(-Math.sin(rad) * nx + Math.cos(rad) * ny) || 1;
    let phi0 = rad, r = R_CREASE, lead = 0, dlOut = 0;
    if (d > 1e-7) {
      if (d < HANG_MIN) { const dl = Math.acos(Math.max(-1, 1 - d / Math.max(R_BEND, 4 * d))); phi0 = rad - up * dl; r = d / (1 - Math.cos(dl)); }
      else { phi0 = rad - up * Math.PI / 2; r = Math.min(R_BEND, d); lead = d - r; }
    } else if (d < -1e-7) {
      let dl = Math.abs(Math.atan2(Math.sin(rad - spineAng), Math.cos(rad - spineAng)));
      if (dl > Math.PI / 2) dl = dl > 0.75 * Math.PI ? dl - Math.PI / 2 : Math.PI - dl;
      dl = Math.min(dl, Math.acos(Math.max(-1, 1 + d / R_BEND)));
      const runJ = (jx - px) * Math.cos(rad) + (jy - py) * Math.sin(rad); if (runJ > 1e-4) dl = Math.max(dl, Math.min(2.4, 2 * Math.atan(-d / runJ)));
      dl = Math.max(dl, dlMin); r = -d / (1 - Math.cos(Math.max(dl, 1e-3)));
      const rCap = Math.min(R_REACH, Math.max(R_BEND, -d * 0.35 + (1 - Math.abs(Math.sin(rad))) * R_REACH));
      if (r > rCap) { dl = Math.max(dl, Math.min(0.79, Math.acos(Math.max(-1, 1 + d / rCap)))); r = Math.min(rCap, -d / (1 - Math.cos(dl))); lead = Math.max(0, (-d - r * (1 - Math.cos(dl))) / Math.sin(dl)); }
      if (r < R_CREASE) { r = R_CREASE; dl = Math.acos(Math.max(-1, 1 + d / R_CREASE)); }
      dlOut = Math.max(0, dl - 1.2 * PITCH * Math.tan(dl / 2) / -d);
      phi0 = rad + up * dl;
    }
    P.x = px; P.y = py; P.rad = rad; P.phi0 = phi0; P.lead = lead; P.dl = dlOut; P.r = Math.max(R_CREASE, Math.min(0.8 * LEAF_W, r));
  }

  const C0 = LEAF_TH + 0.00002, FREE = 0.06, TOUCH = 2 * LEAF_TH, SPREAD = 0.003, RHO = Math.max(0.0008, Math.min(0.0016, 0.25 * R_BEND));
  function hull(pts) {
    pts.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    const cross = (o, p, q) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]), lo = [], up = [];
    for (const p of pts) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
    for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
    lo.pop(); up.pop(); return lo.concat(up);
  }
  function disc(out, x, y, r, id = -1, a0 = 0, sweepBy = TAU) {
    const n = Math.max(Math.abs(sweepBy) < 1 ? 2 : 8, Math.min(160, Math.ceil(Math.abs(sweepBy) * r / 0.00005))), whole = Math.abs(sweepBy) >= TAU - 1e-9;
    for (let q = 0; q <= n; q++) { if (whole && q === n) break; const t = a0 + sweepBy * q / n; out.push([x + r * Math.cos(t), y + r * Math.sin(t), id]); }
  }
  /** The hull's chain from the fold R to the far end E, on the side that arrives along the board. */
  function stringOf(pts, R, E, nbx, nby) {
    const h = hull(pts), n = h.length, nearest = (p) => { let best = Infinity, at = 0; for (let q = 0; q < n; q++) { const d = (h[q][0] - p[0]) ** 2 + (h[q][1] - p[1]) ** 2; if (d < best) { best = d; at = q; } } return [at, best]; };
    let iR = h.indexOf(R), iE = h.indexOf(E), depth = 0;
    if (iE < 0) { const [q, d] = nearest(E); if (d > 0.0005 ** 2) return null; iE = q; }
    if (iR < 0) { const [q, d] = nearest(R); iR = q; depth = Math.sqrt(d); } const far = depth > 0.0003;
    const A = [], B = []; for (let q = iR; ; q = (q + 1) % n) { A.push(h[q]); if (q === iE) break; } for (let q = iR; ; q = (q - 1 + n) % n) { B.push(h[q]); if (q === iE) break; }
    const climb = (ch) => { const p = ch[ch.length - 2], q = ch[ch.length - 1]; if (!p) return Infinity; const dx = q[0] - p[0], dy = q[1] - p[1]; return (dx * nbx + dy * nby) / (Math.hypot(dx, dy) || 1); };
    const ccw = climb(A) <= climb(B), chain = ccw ? A : B;
    if (depth > 0 && !far) { const id = chain[0][2]; let j = 0; if (id !== undefined && id >= 0) while (j + 1 < chain.length - 1 && chain[j + 1][2] === id) j++; if (j) chain.splice(0, j); }
    if (far) chain.unshift(R);
    return { chain, ccw, depth };
  }
  function ease(ch, ccw, pads) {
    const outN = (dx, dy) => (ccw ? [dy, -dx] : [-dy, dx]), out = [ch[0]]; let v = 1, lastT = 0;
    const arc = (cx, cy, r, x0, y0, x1, y1) => { const a0 = Math.atan2(y0 - cy, x0 - cx); let da = Math.atan2(y1 - cy, x1 - cx) - a0; da = Math.atan2(Math.sin(da), Math.cos(da)); const n = Math.max(2, Math.ceil(Math.abs(da) * r / 0.00005)); for (let q = 1; q < n; q++) { const t = a0 + da * q / n; out.push([cx + r * Math.cos(t), cy + r * Math.sin(t), -1]); } };
    while (v < ch.length - 1) {
      const id = ch[v][2]; if (id === undefined || id < 0) { out.push(ch[v++]); continue; }
      let w = v, done = false; while (w + 1 < ch.length - 1 && ch[w + 1][2] === id) w++;
      const F = pads[id];
      if (F[2] < 0.5 * RHO && v - 1 >= lastT) {
        const pi = ch[v - 1], po = ch[w + 1]; let ix = ch[v][0] - pi[0], iy = ch[v][1] - pi[1], ox = po[0] - ch[w][0], oy = po[1] - ch[w][1];
        const legA = Math.hypot(ix, iy), legB = Math.hypot(ox, oy); ix /= legA || 1; iy /= legA || 1; ox /= legB || 1; oy /= legB || 1;
        const turn = Math.atan2(ix * oy - iy * ox, ix * ox + iy * oy);
        if (Math.abs(turn) > 0.09 && Math.abs(turn) < 2.1) {
          const n1 = outN(ix, iy), n2 = outN(ox, oy); let bx = n1[0] + n2[0], by = n1[1] + n2[1]; const l = Math.hypot(bx, by) || 1; bx /= l; by /= l;
          for (let rho = RHO; rho >= 0.12 * RHO && !done; rho *= 0.95) {
            const cx = F[0] - bx * (rho - F[2]), cy = F[1] - by * (rho - F[2]);
            const tA = (cx - pi[0]) * ix + (cy - pi[1]) * iy, qx = pi[0] + ix * tA, qy = pi[1] + iy * tA, dA = -((cx - qx) * n1[0] + (cy - qy) * n1[1]); if (dA < 0 || dA > rho) continue;
            const uA = Math.sqrt(Math.max(0, 4 * rho * rho - (rho + dA) ** 2)), ax = qx - ix * uA, ay = qy - iy * uA, Ax = ax + n1[0] * rho, Ay = ay + n1[1] * rho;
            const tB = (cx - ch[w][0]) * ox + (cy - ch[w][1]) * oy, q2x = ch[w][0] + ox * tB, q2y = ch[w][1] + oy * tB, dB = -((cx - q2x) * n2[0] + (cy - q2y) * n2[1]); if (dB < 0 || dB > rho) continue;
            const uB = Math.sqrt(Math.max(0, 4 * rho * rho - (rho + dB) ** 2)), ex = q2x + ox * uB, ey = q2y + oy * uB, Bx = ex + n2[0] * rho, By = ey + n2[1] * rho;
            const sA = (ax - pi[0]) * ix + (ay - pi[1]) * iy, sB = (po[0] - ex) * ox + (po[1] - ey) * oy; if (sA < 0.00002 || sB < 0.00002 || sA > legA || sB > legB) continue;
            const m1x = (Ax + cx) / 2, m1y = (Ay + cy) / 2, m2x = (Bx + cx) / 2, m2y = (By + cy) / 2;
            out.push([ax, ay, -1]); arc(Ax, Ay, rho, ax, ay, m1x, m1y); out.push([m1x, m1y, -1]); arc(cx, cy, rho, m1x, m1y, m2x, m2y); out.push([m2x, m2y, -1]); arc(Bx, By, rho, m2x, m2y, ex, ey); out.push([ex, ey, -1]);
            lastT = w + 1; done = true;
          }
        }
      }
      if (!done) for (let q = v; q <= w; q++) out.push(ch[q]);
      v = w + 1;
    }
    out.push(ch[ch.length - 1]); return out;
  }
  /** A string with its bends, less the points that lie on top of one another. */
  function pathOf({ chain, ccw }, pads) {
    const full = ease(chain, ccw, pads), thin = [full[0]];
    for (let v = 1; v < full.length - 1; v++) { const p = thin[thin.length - 1]; if ((full[v][0] - p[0]) ** 2 + (full[v][1] - p[1]) ** 2 >= 0.00005 ** 2) thin.push(full[v]); }
    thin.push(full[full.length - 1]); return thin;
  }
  /** A way with points where the padding of the next one grows. It is padded at its points, and without these a pile swelled beside the fold
   *  or not by whether a corner happened to lie there. */
  function marked(way) {
    const out = [way[0]]; let s = 0, next = SPREAD / 6;
    for (let v = 1; v < way.length; v++) {
      const p = way[v - 1], q = way[v], l = Math.hypot(q[0] - p[0], q[1] - p[1]);
      for (; next <= SPREAD + 1e-9 && next < s + l; next += SPREAD / 6) if (next > s + 0.00003 && next < s + l - 0.00003) { const f = (next - s) / l; out.push([p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f]); }
      s += l; out.push(q);
    }
    return out;
  }
  /** Between two ways from a fold to one end: at every share of their lengths, `t` of the way from P to Q. */
  const lengthOf = (ch) => { let l = 0; for (let v = 1; v < ch.length; v++) l += Math.hypot(ch[v][0] - ch[v - 1][0], ch[v][1] - ch[v - 1][1]); return l; };
  const SHARES = Array.from({ length: 160 }, (_, c) => (c / 159) ** 1.5), _m1 = shape(160), _m2 = shape(160);
  function mixed(P, Q, t) {
    const p = lengthOf(P), q = lengthOf(Q); sampleChain(P, SHARES.map((x) => x * p), _m1); sampleChain(Q, SHARES.map((x) => x * q), _m2);
    return SHARES.map((_, c) => [_m1.x[c] + (_m2.x[c] - _m1.x[c]) * t, _m1.y[c] + (_m2.y[c] - _m1.y[c]) * t]);
  }
  /** A pile wrapped taut over a propped board, from the innermost sheet out: their folds `roots`, the bridge under them [[x, y, pad], ...] from the
   *  joint J, the board's direction bd and its inner normal nb, the spine's direction t0 at the first fold. A string is a hull of hundreds of
   *  points, so it is drawn for some sheets, close together at the inside, where each lies in a wider bend than the last, further and further
   *  apart outwards; the others lie between two of those (`onPile`).
   *  {strings: [{n: which sheet, chain: its polyline}], ccw}, or null when one cannot be drawn. */
  function tautPile(roots, bridge, J, bd, [nbx, nby], t0) {
    const pads0 = bridge.map((p) => p.slice()), base = [], strings = []; for (let d = 0; d <= FREE; d += 0.002) pads0.push([J[0] + bd[0] * d, J[1] + bd[1] * d, C0]);
    pads0.forEach((p, j) => disc(base, p[0], p[1], p[2], j));
    const last = roots.length - 1, drawn = new Set([0, last - 3, last - 2, last - 1, last]); for (let q = 1; q < last; q = Math.ceil(q * 1.35)) drawn.add(q);
    let prev = null, prevCcw = true, was = 0;
    for (const a of [...drawn].filter((n) => n >= 0 && n <= last).sort((p, q) => p - q)) {
      const R = [roots[a][0], roots[a][1]], pts = prev ? [] : base.slice(), pads = prev ? [] : pads0.slice(), h = C0 + PITCH * a, L = FREE + 0.001 * a, E = [J[0] + bd[0] * L + nbx * h, J[1] + bd[1] * L + nby * h];
      if (prev) {
        const m = a - was, padAt = (r) => { const t = Math.min(1, r / SPREAD); return m * (TOUCH + (PITCH - TOUCH) * t * t * (3 - 2 * t)); }, r0 = Math.min(m * TOUCH * 0.9, Math.max(0, Math.hypot(R[0] - prev[0][0], R[1] - prev[0][1]) - 0.00001)); let run = 0, was1 = NaN;
        pads.push([prev[0][0], prev[0][1], r0]); disc(pts, prev[0][0], prev[0][1], r0, pads.length - 1);
        for (let v = 1; v < prev.length; v++) {
          const p = prev[v - 1], q = prev[v]; let dx = q[0] - p[0], dy = q[1] - p[1]; const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l; const ox = prevCcw ? dy : -dy, oy = prevCcw ? -dx : dx, dp = padAt(run); run += l; const dq = padAt(run);
          const way = Math.atan2(oy, ox), bend = Math.atan2(Math.sin(way - was1), Math.cos(way - was1)); was1 = way;
          if (Math.abs(bend) > 0.1) { pads.push([p[0], p[1], dp]); disc(pts, p[0], p[1], dp, pads.length - 1, way - bend, bend); }
          pts.push([p[0] + ox * dp, p[1] + oy * dp], [q[0] + ox * dq, q[1] + oy * dq]);
        }
      }
      pts.push(R, E);
      const res = stringOf(pts, R, E, nbx, nby); if (!res) return null;
      let way = pathOf(res, pads);
      if (a === 0 && t0) {
        const sg = res.ccw ? 1 : -1, cx = R[0] - t0[1] * sg * RHO, cy = R[1] + t0[0] * sg * RHO, more = pts.slice(); disc(more, cx, cy, RHO, -1, Math.atan2(R[1] - cy, R[0] - cx), sg * 100 * Math.PI / 180);
        const arc = stringOf(more, R, E, nbx, nby), less = arc && arc.ccw === res.ccw ? smooth01((arc.depth - 0.00002) / 0.0004) : 1;
        if (less < 1) way = less > 0 ? mixed(pathOf(arc, pads), way, less) : pathOf(arc, pads);
      }
      if (way.some((p) => !Number.isFinite(p[0] + p[1]))) return null;
      way = marked(way);
      strings.push({ n: a, chain: way }); prev = way; prevCcw = res.ccw; was = a;
    }
    return { strings, ccw: prevCcw };
  }
  /** Two lies of a sheet that hardly differ, mixed: at every length the heading `t` of the way from A's to B's. (C is neither of them.) */
  function blend(A, B, cols, t, C) {
    C.x[0] = A.x[0] + (B.x[0] - A.x[0]) * t; C.y[0] = A.y[0] + (B.y[0] - A.y[0]) * t; C.h[0] = A.h[0] + (near(B.h[0], A.h[0]) - A.h[0]) * t;
    for (let c = 1; c < cols.length; c++) {
      const ax = A.x[c] - A.x[c - 1], ay = A.y[c] - A.y[c - 1], bx = B.x[c] - B.x[c - 1], by = B.y[c] - B.y[c - 1], ha = Math.atan2(ay, ax), h = ha + (near(Math.atan2(by, bx), ha) - ha) * t, la = Math.hypot(ax, ay), l = la + (Math.hypot(bx, by) - la) * t;
      C.x[c] = C.x[c - 1] + l * Math.cos(h); C.y[c] = C.y[c - 1] + l * Math.sin(h); C.h[c] = A.h[c] + (near(B.h[c], A.h[c]) - A.h[c]) * t;
    }
  }
  const laid = (s, cols) => { if (s.cols !== cols) { s.cols = cols; s.S = shape(cols.length); sampleChain(s.chain, cols, s.S); } return s.S; };
  /** The `n`-th sheet of a wrapped pile. */
  function onPile({ strings }, n, cols, S) {
    let q = 0; while (q < strings.length - 1 && strings[q].n < n) q++;
    const hi = strings[q], lo = strings[q - 1]; if (hi.n === n || !lo) { sampleChain(hi.chain, cols, S); return; }
    blend(laid(lo, cols), laid(hi, cols), cols, (n - lo.n) / (hi.n - lo.n), S);
  }
  /** The sheet that would lie `n` slots outside the wrapped sheet `chain`, from a fold of its own further along the spine. */
  function outside(chain, ccw, n, fold) {
    const d = n * PITCH, step = Math.max(1, Math.floor(chain.length / 60)), out = [fold];
    for (let v = 0; v < chain.length; v += v + step < chain.length || v === chain.length - 1 ? step : chain.length - 1 - v) {
      const a = chain[Math.max(0, v - 1)], b = chain[Math.min(chain.length - 1, v + 1)], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
      const x = chain[v][0] + (ccw ? dy : -dy) / l * d, y = chain[v][1] + (ccw ? -dx : dx) / l * d, q = out[out.length - 1];
      if (out.length < 2 || (x - q[0]) * dx + (y - q[1]) * dy > 0) out.push([x, y]); if (v === chain.length - 1) break;
    }
    return out;
  }
  const _mpt = (q) => [_mp[q * 2], _mp[q * 2 + 1]];
  /** What a pile over the back (front = false) or the front board wraps: the mull from the joint to the strip, the case's crest, the
   *  strip up to the innermost fold. */
  function bridgeUnder(front, roots) {
    const g0 = front ? I_GROOVE_F0 : I_GROOVE_B + 1, step = front ? -1 : 1, strip0 = MULL_LIP + 1, strip1 = strip0 + MULL_STRIP, flat = (q) => (front ? strip1 + 1 + MULL_LIP - q : q), out = [];
    for (let q = 0; q <= MULL_LIP; q++) { const p = _mpt(flat(q)); out.push([p[0], p[1], C0]); }
    facePt(g0, _b); const R = roots[0], reach = Math.hypot(R[0] - _b.x, R[1] - _b.y) + 0.0003;
    for (let k = front ? 1 : 0; k <= (front ? 4 : 3); k++) { facePt(g0 + step * k, _a); if (Math.hypot(_a.x - _b.x, _a.y - _b.y) <= reach) out.push([_a.x, _a.y, C0]); }
    outerPt(g0, _a); out.push([_a.x, _a.y, C0]);
    let best = Infinity, at = strip0; for (let q = strip0; q <= strip1; q++) { const d = (_mp[q * 2] - R[0]) ** 2 + (_mp[q * 2 + 1] - R[1]) ** 2; if (d < best) { best = d; at = q; } }
    for (let q = front ? strip1 : strip0; q !== at; q += step) { const p = _mpt(q); let c = Infinity; for (const r of roots) c = Math.min(c, Math.hypot(p[0] - r[0], p[1] - r[1])); out.push([p[0], p[1], Math.max(0, Math.min(C0, c - 0.00001))]); }
    facePt(front ? I_GROOVE_F0 - 6 : I_GROOVE_B + 5, _a); facePt(g0, _b); const dx = _b.x - _a.x, dy = _b.y - _a.y, l = Math.hypot(dx, dy) || 1;
    return { bridge: out, joint: _mpt(front ? strip1 + 1 + MULL_LIP : 0), t0: [dx / l, dy / l] };
  }

  /** The front board's joint and heading in caseFrame: the chain's own pose, whatever the body does. */
  const _pinP = new THREE.Vector3(), _pinT = new THREE.Vector3();
  function frontFrameCase() {
    caseFrame.worldToLocal(caseBones[B_FRONT].getWorldPosition(_pinP)); caseFrame.worldToLocal(caseBones[caseBones.length - 1].getWorldPosition(_pinT));
    return [_pinP.x, _pinP.y, Math.atan2(_pinT.y - _pinP.y, _pinT.x - _pinP.x)];
  }
  /** Closing from the back: the body moves so that the front board stays where the reader saw it lie. (body = C F_open F_now^-1 C^-1, C the
   *  caseFrame's matrix, F the front board's frame in it.) */
  const _mA = new THREE.Matrix4(), _mB = new THREE.Matrix4(), _mC = new THREE.Matrix4(), _mD = new THREE.Matrix4(), _vS = new THREE.Vector3();
  const frameMat = (m, f) => m.makeRotationZ(f[2]).setPosition(f[0], f[1], 0);
  function pinBody() {
    body.quaternion.identity(); body.position.set(0, 0, 0);
    if (caseState.side !== 'back' || !pinRef) return;
    const now = frontFrameCase(); caseFrame.updateMatrix();
    _mB.copy(frameMat(_mD, now)).invert(); _mC.copy(caseFrame.matrix).invert();
    const w = pinFrom ? smooth01(openK) : 1, pin = pinRef.map((x, q) => (pinFrom ? pinFrom[q] + ((q === 2 ? near(x, pinFrom[2]) : x) - pinFrom[q]) * w : x));
    _mA.copy(caseFrame.matrix).multiply(frameMat(_mD, pin)).multiply(_mB).multiply(_mC);
    _mA.decompose(body.position, body.quaternion, _vS);
  }
  /** The lowest BOARD rests on the desk, whichever way the book moves. Grooves and round may hang into the hollow and never lift it.
   *  Read in root space (the desk is z = -HALF_T), with the whole chain brought up to date first. */
  const _v = new THREE.Vector3();
  function reseat() {
    body.updateWorldMatrix(true, true); let low = Infinity;
    for (let i = 0; i < caseBones.length; i++) {
      if (openSide !== 'back' && caseBoneS[i] > S_BEND0 + 1e-6 && caseBoneS[i] < S_BEND1 - 1e-6) continue;
      caseFrame.worldToLocal(caseBones[i].getWorldPosition(_v)).applyMatrix4(caseFrame.matrix).applyMatrix4(body.matrix);
      low = Math.min(low, _v.z);
    }
    body.position.z -= low + HALF_T; body.updateWorldMatrix(true, true);
  }

  let openK = null, openSide = 'front';
  let page = 0;
  let turnPhase = null, turnWad = 1;
  let source = null;
  const LAST = N_LEAF - split - 1, maxPage = () => Math.max(0, source ? Math.min(source.count - 1, LAST) : LAST);
  const clamp01 = (t) => Math.min(1, Math.max(0, t));
  const airborne = () => (turnPhase === null ? 0 : Math.min(turnWad, N_LEAF - split - page));
  const LAG = 0.45, CLUMPS = 40, lags = new Float64Array(N_LEAF), own = (i) => { const r = Math.sin((i + 1) * 12.9898) * 43758.5453; return r - Math.floor(r); };
  let lagsPage = -1, lagsN = 0;
  /** How far the j-th of n sheets in the air is behind the first, of the way the last one is: 0..1. */
  function lagOf(j, n) {
    if (lagsPage !== page || lagsN !== n) {
      lagsPage = page; lagsN = n; let at = 0, last = 0;
      for (let q = 0; q < n;) {
        const many = n <= CLUMPS ? 1 : Math.max(1, Math.round(n / CLUMPS * (0.5 + Math.sin(Math.PI * (q + 0.5) / n)) * (0.5 + own(page + q)))), end = Math.min(n, q + many);
        last = at; at += (end - q) * (0.6 + 0.8 * own(page + q + 0.5)); while (q < end) lags[q++] = last;
      }
      for (let q = 0; q < n; q++) lags[q] /= last || 1;
    }
    return lags[j];
  }
  const phaseOf = (j, n) => (n > 1 ? clamp01(turnPhase * (1 + LAG) - LAG * lagOf(j, n)) : turnPhase);
  /** Whether one sees a face of the j-th of n sheets in the air, or it is inside a clump. */
  const bare = (j, n) => j === 0 || j === n - 1 || lagOf(j, n) !== lagOf(j - 1, n) || lagOf(j, n) !== lagOf(j + 1, n);
  /** Sheets turned, counting one in the air by how far it has gone. */
  function turnedSheets() { const n = airborne(); let t = split + page; for (let j = 0; j < n; j++) t += smooth01(phaseOf(j, n)); return t; }

  const hasOpened = { front: false, back: false };
  const props = [0, 0]; let propsAt = -1;
  const placeA = new Float64Array(N_LEAF * 6), placeB = new Float64Array(N_LEAF * 6), _q = { x: 0, y: 0, phi0: 0, lead: 0, r: 1, rad: 0 };
  const keep = (to, i) => { const o = i * 6; to[o] = P.x; to[o + 1] = P.y; to[o + 2] = P.phi0; to[o + 3] = P.lead; to[o + 4] = P.r; to[o + 5] = P.rad; };
  const kept = (from, i) => { const o = i * 6; _q.x = from[o]; _q.y = from[o + 1]; _q.phi0 = from[o + 2]; _q.lead = from[o + 3]; _q.r = from[o + 4]; _q.rad = from[o + 5]; return _q; };
  const _fj = { x: 0, y: 0 }, _w1 = shape(FINE.length), _w2 = shape(FINE.length), outermost = (turned) => (turned ? 0 : N_LEAF - 1);
  function poseAll() {
    const k = openK ?? 0, turnedNow = turnedSheets(), reading = clamp01(turnedNow / N_LEAF);
    if (reading !== propsAt) { poseCase(1, openSign, reading, 'front'); props[0] = caseState.beta; props[1] = caseState.alpha; propsAt = reading; }
    poseCase(k, openSign, reading, openSide);
    pinBody(); reseat();
    refreshCloth(); thinShoulders(); refreshSkin(); archSet(caseState.c);
    const kL = Math.min(1, k), centre = split + page, air = airborne(), rest = centre + air;
    const aF = boardAng(B_FRONT, caseBones.length - 1), aB = boardAng(B_BACK, 0), nfx = Math.sin(aF), nfy = -Math.cos(aF), nbx = -Math.sin(aB), nby = Math.cos(aB);
    facePt(I_GROOVE_F1, _fj); const jfx = _fj.x + nfx * SHEET_LIFT, jfy = _fj.y + nfy * SHEET_LIFT;
    facePt(I_GROOVE_B, _fj); const jbx = _fj.x + nbx * SHEET_LIFT, jby = _fj.y + nby * SHEET_LIFT;
    const swing = Math.abs(Math.atan2(Math.sin(aF - aB), Math.cos(aF - aB))) * 180 / Math.PI;
    if (swing >= 95 || k === 1) hasOpened[openSide] = true;
    const drop = hasOpened[openSide] && k < 1 ? smooth01((95 - swing) / 20) : 0;
    const flop = openSide === 'front' ? (k === 0 ? 1 : drop) : 0, flopR = openSide === 'back' ? (k === 0 ? 1 : drop) : 0;
    if (k === 0) hasOpened.front = hasOpened.back = false;
    const lift = headGap * (1 - smooth01(k / 0.15)), gap = openSide === 'back' ? 0 : lift, gapR = lift - gap;

    let dl = 0;
    const lastB = flopR > 0 ? N_LEAF : rest, firstA = flop > 0 ? 0 : centre;
    for (let i = 0; i < lastB; i++) { place(i, aF + (turnedFan(i) - 180) * Math.PI / 180 * kL, (i + 0.5) * PITCH + gap, nfx, nfy, jfx, jfy, dl); dl = P.dl; keep(placeB, i); }
    dl = 0;
    for (let i = N_LEAF - 1; i >= firstA; i--) { place(i, aB + restingFan(i) * Math.PI / 180 * kL, (N_LEAF - 0.5 - i) * PITCH + gapR, nbx, nby, jbx, jby, dl); dl = P.dl; keep(placeA, i); }
    poseMull(1 - turnedNow / N_LEAF); poseBands();

    const taut = { A: null, B: null }, withAir = air <= 2 ? air : 0, over = smooth01(3 * swing / (180 - (props[0] + props[1]) * 180 / Math.PI) - 1);
    const wrap = (front, count, from, ang, inner) => {
      const tight = over * smooth01(((front ? caseState.alpha : caseState.beta) - 0.01) / 0.02), of = front ? (i) => i : (i) => N_LEAF - 1 - i, roots = []; if (count < 1 || tight <= 0) return null;
      for (let n = 0; n < count; n++) { const i = of(n); roots.push([from[i * 6], from[i * 6 + 1]]); }
      const u = bridgeUnder(front, roots), pile = tautPile(roots, u.bridge, u.joint, [Math.cos(ang), Math.sin(ang)], inner, u.t0); return pile && Object.assign(pile, { count, of, tight });
    };
    if (k > 0 && flopR < 1 && props[0] > 0.01 && caseState.beta > 0.01) taut.A = wrap(false, N_LEAF - rest + withAir, placeA, aB, [nbx, nby]);
    if (k > 0 && flop < 1 && props[1] > 0.01 && caseState.alpha > 0.01) taut.B = wrap(true, centre + withAir, placeB, aF, [nfx, nfy]);

    for (const s of sets) s.used = 0; for (const d of draws) d.faces.n = d.walls.n = 0;
    dress(centre, air);
    const depth = (pile, i) => (pile && pile.of(i) < pile.count ? pile.count - pile.of(i) : 0);
    /** Sheet i as it lies on `pile`, whose taut lie `string` gives; or, `string` left out, as in a pile that isn't wrapped. */
    const lay = (pile, from, i, cols, S, string) => {
      if (!string) samplePath(kept(from, i), cols, S);
      else if (pile.tight >= 1) string(S);
      else { samplePath(kept(from, i), cols, _w1); string(_w2); blend(_w1, _w2, cols, pile.tight, S); }
      return S;
    };
    const lie = (pile, from, i, cols, S) => lay(pile, from, i, cols, S, depth(pile, i) ? (C) => onPile(pile, pile.of(i), cols, C) : null);
    const land = (pile, n, from, i, cols, S) => (!pile || depth(pile, i) ? lie(pile, from, i, cols, S)
      : lay(pile, from, i, cols, S, (C) => sampleChain(outside(pile.strings[pile.strings.length - 1].chain, pile.ccw, n, [from[i * 6], from[i * 6 + 1]]), cols, C)));
    for (let i = 0; i < N_LEAF; i++) {
      const flying = i >= centre && i < rest, turned = i < centre, deep = flying ? 0 : depth(taut.A, i) || depth(taut.B, i), p = pageOf(i);
      const set = p ? open : !deep ? coarse : deep < 5 ? fine : bent, w = turned ? flop : flopR; let S;
      if (flying) between(land(taut.A, rest - i, placeA, i, set.cols, set.A), land(taut.B, i - centre + 1, placeB, i, set.cols, set.B), set.cols, flightWeight(phaseOf(i - centre, air)), S = set.C);
      else if (w > 0 && w < 1) between(lie(taut.A, placeA, i, set.cols, set.A), lie(taut.B, placeB, i, set.cols, set.B), set.cols, turned ? () => 1 - w : () => w, S = set.C);
      else S = turned === (w === 0) ? lie(taut.B, placeB, i, set.cols, set.B) : lie(taut.A, placeA, i, set.cols, set.A);
      const row = writeRow(set, S, i), d = draws[sets.indexOf(set)];
      if (p) p.row = row;
      else if (flying ? bare(i - centre, air) : w > 0 && i === outermost(turned)) show(d.faces, row);
      show(d.walls, row);
    }
    const same = (j) => j > 0 && j < air && lagOf(j, air) === lagOf(j - 1, air);
    for (let i = centre; i < rest; i++) neighbours(i, same(i - centre), !same(i - centre) && !same(i - centre + 1));
    for (const i of [0, centre - 1, rest, N_LEAF - 1]) if (i >= 0 && i < N_LEAF) neighbours(i, false);
    for (let i = 0; i < centre - 1; i++) shut(i, i + 1);
    for (let i = N_LEAF - 1; i > rest; i--) shut(i, i - 1);
    light(centre, air);
    for (const d of draws) for (const q of [d.faces, d.walls]) { q.mesh.geometry.instanceCount = q.n; q.mesh.visible = q.n > 0; q.rows.needsUpdate = true; }
    for (const p of pages) { const i = p.leaf, flying = i >= centre && i < rest; p.faces[0].visible = k > 0 && i >= 0 && (flying || i === rest || (flop > 0 && i === 0)); p.faces[1].visible = k > 0 && i >= 0 && (flying || i === centre - 1 || (flopR > 0 && i === N_LEAF - 1)); }
    mull.visible = k > 0;
    for (const s of sets) if (s.used) s.tex.needsUpdate = true;
  }

  const BINS = 32, _seen = new Uint8Array(BINS);
  function skyAt(x, y, h, side, others) {
    _seen.fill(0); const tx = Math.cos(h), ty = Math.sin(h), nx = -ty * side, ny = tx * side;
    for (const [set, row] of others) {
      const d = set.data, o0 = row * set.w * 4; let was = NaN;
      for (let c = 0; c < set.n; c += c < set.dense ? set.step : 1) {
        const o = o0 + c * 4, dx = d[o] - x, dy = d[o + 1] - y, up = dx * nx + dy * ny, along = dx * tx + dy * ty, r = Math.hypot(along, up);
        const v = r < 1e-6 || up <= 0 ? NaN : along / r;
        if (v === v && was === was) { const a = Math.floor((Math.min(v, was) + 1) / 2 * BINS), b = Math.ceil((Math.max(v, was) + 1) / 2 * BINS); for (let q = Math.max(0, a); q < Math.min(BINS, b); q++) _seen[q] = 1; }
        was = v;
      }
    }
    let free = 0; for (let q = 0; q < BINS; q++) free += 1 - _seen[q];
    const V = free / BINS; return V / (1 - 0.72 * (1 - V));
  }
  function light(centre, air) {
    const rest = centre + air, around = [];
    for (const i of new Set([centre - 1, rest, centre, rest - 1])) if (i >= 0 && i < N_LEAF) around.push(i);
    for (const p of pages) {
      if (p.leaf < 0 || !around.includes(p.leaf)) continue; const i = p.leaf, row = drawnRow[i], d = open.data, o0 = row * open.w * 4, flying = i >= centre && i < rest;
      const others = around.filter((j) => j !== i).map((j) => [drawnIn[j], drawnRow[j]]); others.push([open, row]);
      let was = 0, lit = null;
      for (let c = 0; c < open.n; c = c < DENSE ? Math.min(DENSE, c + 8) : c + 1) {
        const o = o0 + c * 4, x = d[o], y = d[o + 1], h = d[o + 2], up = !flying && i >= rest ? 1 : -1, a = up > 0 || flying ? skyAt(x - Math.sin(h) * LEAF_TH, y + Math.cos(h) * LEAF_TH, h, 1, others) : 1, b = up < 0 || flying ? skyAt(x + Math.sin(h) * LEAF_TH, y - Math.cos(h) * LEAF_TH, h, -1, others) : 1;
        for (let q = lit ? was + 1 : 0; q <= c; q++) { const t = lit ? (q - was) / (c - was) : 1, ra = lit ? lit[0] + (a - lit[0]) * t : a, rb = lit ? lit[1] + (b - lit[1]) * t : b; d[o0 + q * 4 + 3] = Math.floor(clamp01(ra) * 1023) + clamp01(rb) * 0.998; }
        was = c; lit = [a, b];
      }
    }
  }

  const art = new Map();
  const pageOf = (leaf) => { for (const p of pages) if (p.leaf === leaf) return p; return null; };
  /** Puts the picture of `spread` on a side of a page, blank paper until it is there, or for undefined. One that got lost is asked for again (`inked`). */
  function wear(p, side, spread) {
    if (p.art[side] === spread) return; p.art[side] = spread;
    const mat = side ? p.verso : p.recto, put = (t) => { if (p.art[side] !== spread || mat.map === t) return; mat.map = t; onPageFace(mat, t === WHITE ? null : t); };
    const t = spread === undefined ? null : picture(spread); if (t?.isTexture) { put(t); return; }
    put(WHITE); t?.then((x) => { if (x) put(x); else if (p.art[side] === spread) p.art[side] = undefined; });
  }
  /** Whether the picture of an opening is still of use: of the open pages or their neighbours, on a page now, or asked for ahead. */
  const wanted = (s) => Math.abs(s - page) <= 1 || ahead.has(s) || pages.some((p) => p.leaf >= 0 && p.art.includes(s));
  /** The picture of an opening, or a promise of it. A source is told how to ask whether it is still wanted: leafing on, one passes many. */
  function picture(spread) {
    if (!source || spread < 0 || spread >= source.count) return null;
    let t = art.get(spread);
    if (!t) {
      const from = source, use = () => source === from && wanted(spread), got = Promise.resolve(from.get(spread, use)).catch(() => null).then((x) => {
        if (x && !use()) { if (from.dispose !== false) x.dispose?.(); x = null; }
        if (art.get(spread) === got) { if (x) art.set(spread, x); else art.delete(spread); }
        return x;
      });
      art.set(spread, t = got);
    }
    return t;
  }
  /** Which sheets are open to the eye, and what they show. */
  function dress(centre, air) {
    const rest = centre + air, want = (air > 1 ? [centre - 1, centre, rest - 1, rest] : [centre - 1, centre, centre + 1, centre - 2]).filter((i) => i >= 0 && i < N_LEAF);
    const free = pages.filter((p) => !want.includes(p.leaf));
    for (const i of want) if (!pageOf(i)) free.pop().leaf = i;
    for (const p of free) if (!want.includes(p.leaf)) p.leaf = -1;
    if (!openK) return;
    for (const p of pages) if (p.leaf >= 0) {
      const s = p.leaf - split; wear(p, 0, (air < 2 ? p.leaf > centre - 2 : p.leaf === centre || p.leaf === rest) ? s : undefined); wear(p, 1, (air < 2 ? p.leaf < centre + 1 : p.leaf === rest - 1 || p.leaf === centre - 1) ? s + 1 : undefined);
    }
  }
  /** Whether the open pages have their pictures (a shut book needs none). Asks again for one that was lost. */
  function inked() {
    if (!source || !openK || page >= source.count) return true;
    dress(split + page, airborne()); return !!art.get(page)?.isTexture;
  }
  /** Lets go of pictures far from the opening, unless a page still wears them. */
  function tidy() {
    const worn = new Set(); for (const p of pages) worn.add(p.recto.map).add(p.verso.map);
    for (const [s, t] of art) if (t.isTexture && Math.abs(s - page) > 1 && !worn.has(t) && !ahead.has(s)) { art.delete(s); if (source?.dispose !== false) t.dispose(); }
  }
  const ahead = new Set();
  /** Has pictures made before they are needed, and keeps them until it is told of others: a long skip asks for where it is going first. The promise
   *  it gives is kept when all of them are there. */
  function prepare(...spreads) { ahead.clear(); for (const s of spreads) ahead.add(s); return Promise.all(spreads.map(picture)); }
  function setSpreadSource(s) {
    for (const t of art.values()) if (t.isTexture && source?.dispose !== false) t.dispose();
    art.clear(); ahead.clear();
    for (const p of pages) { p.art = [undefined, undefined]; for (const m of [p.recto, p.verso]) if (m.map !== WHITE) { m.map = WHITE; onPageFace(m, null); } }
    source = s && s.count > 0 && typeof s.get === 'function' ? s : null; page = 0; turnPhase = null;
    poseAll();
    return source ? source.count : 0;
  }
  /** A list of ready textures, one per spread. They stay the caller's. */
  function setSpreadTextures(textures) { const list = textures.slice(); return setSpreadSource({ count: list.length, get: (i) => list[i], dispose: false }); }

  /** k 0..1: how far the cover `side` has swung. Shut from the back, the finished book lies on its front cover. */
  function setOpen(k, side = openSide) {
    k = clamp01(k); side = side === 'back' ? 'back' : 'front';
    if (k === openK && side === openSide) return;
    openK = k; openSide = side; if (k === 1 || side === 'front') pinFrom = null; poseAll();
  }
  /** `stay`: the shut book is about to be opened at `n`. Shut from its back it lies elsewhere for every page, and would hop to n's place. */
  function setPage(n, stay = false) {
    n = Math.max(0, Math.min(maxPage(), Math.round(n)));
    if (n === page && turnPhase === null) return page;
    pinFrom = stay && openK === 0 && openSide === 'back' ? pinFrom ?? pinRef : null;
    page = n; turnPhase = null; turnWad = 1; poseAll(); tidy();
    return page;
  }
  /** `count` sheets in the air from the current page, phase 0 (lying on the right) to 1 (on the left); then setPage(page + count).
   *  Turning back: setPage(page - count) and run the phase from 1 to 0. */
  function poseTurn(phase, count = 1) {
    if (page > maxPage()) return false;
    turnPhase = clamp01(phase); turnWad = Math.max(1, Math.round(count)); poseAll();
    return true;
  }
  /** The film driver: a page every `secondsPerPage`, turning for `turnFraction` of it. */
  function riffle(t, { start = 0, secondsPerPage = 1.2, turnFraction = 0.72 } = {}) {
    if (!source) return 0;
    const local = Math.max(0, t - start), n = Math.floor(local / secondsPerPage), at = Math.min(n, maxPage());
    page = at; turnWad = 1; turnPhase = n > maxPage() ? null : Math.min(1, (local % secondsPerPage) / secondsPerPage / turnFraction);
    if (at === maxPage()) turnPhase = null;
    poseAll(); tidy();
    return at;
  }
  function layFlat() { root.rotation.set(-Math.PI / 2, 0, 0); root.updateMatrixWorld(true); return root; }
  /** The shut case in root space, for seating it. */
  function seatBox() {
    const b = new THREE.Box3(new THREE.Vector3(-(JOINT_X + LIP + SPINE_D), -HALF_H, -HALF_T - 0.0002), new THREE.Vector3(FORE_X, HALF_H, HALF_T + 0.0002));
    return b.applyMatrix4(root.matrix);
  }
  const _ro = new THREE.Vector3(), _rd = new THREE.Vector3(), _ri = new THREE.Matrix4();
  /** Which open page a ray meets first, where it lies now: 1 the right one, -1 the left one, 0 none (the case, or past the book).
   *  `from` and `along`, its origin and direction, in the world. */
  function pageAt(from, along) {
    pageFrame.updateWorldMatrix(true, false); _ri.copy(pageFrame.matrixWorld).invert(); _ro.copy(from).applyMatrix4(_ri); _rd.copy(from).add(along).applyMatrix4(_ri).sub(_ro);
    let near = Infinity, side = 0; const centre = split + page;
    for (const [i, s] of [[centre - 1, -1], [centre + airborne(), 1]]) {
      if (i < 0 || i >= N_LEAF || !drawnIn[i]) continue; const p = api.sheet(i);
      for (let q = 1; q < p.length; q++) {
        const [ax, ay] = p[q - 1], ux = p[q][0] - ax, uy = p[q][1] - ay, den = _rd.x * uy - _rd.y * ux; if (Math.abs(den) < 1e-15) continue;
        const t = ((ax - _ro.x) * uy - (ay - _ro.y) * ux) / den, u = ((ax - _ro.x) * _rd.y - (ay - _ro.y) * _rd.x) / den;
        if (t > 0 && t < near && u >= 0 && u <= 1 && Math.abs(_ro.z + _rd.z * t) <= LEAF_H / 2) { near = t; side = s; }
      }
    }
    return side;
  }
  /** What one sees of the shut book, as it lies now, in two plain meshes and the headbands: for a distance, and for as long as
   *  nobody touches it. It outlives the rig: it wears the cover's material, and edges and headbands of its own. The caller disposes the
   *  geometries and those two materials. */
  function still() {
    root.updateMatrixWorld(true); caseMesh.skeleton.update();
    const out = new THREE.Group(); out.position.copy(root.position); out.quaternion.copy(root.quaternion);
    const home = new THREE.Matrix4().copy(root.matrixWorld).invert(), M = new THREE.Matrix4(), N = new THREE.Matrix3(), B = new THREE.Matrix4(), v = new THREE.Vector3();
    const mesh = (geo, mat, name, book) => { const m = new THREE.Mesh(geo, mat); m.name = name; m.raycast = noRay; m.userData.noSupportCheck = true; if (book) m.userData.book = book; geo.computeBoundingSphere(); out.add(m); return m; };
    {
      const at = caseGeo.attributes, used = new Map(), index = [], src = caseGeo.index.array, end = idxOuter.length + idxRim.length, bones = caseMesh.skeleton.boneMatrices;
      for (let q = 0; q < end; q++) { let to = used.get(src[q]); if (to === undefined) used.set(src[q], to = used.size); index.push(to); }
      const geo = new THREE.BufferGeometry(), put = {}; for (const k of ['position', 'normal', 'uv', 'cloth', 'tangent', 'plain']) put[k] = new Float32Array(used.size * at[k].itemSize);
      const toRoot = new THREE.Matrix4().multiplyMatrices(home, caseMesh.matrixWorld).multiply(caseMesh.bindMatrixInverse);
      for (const [from, to] of used) {
        const e = M.elements; e.fill(0); for (let q = 0; q < 4; q++) { const w = at.skinWeight.getComponent(from, q); if (w) { const o = at.skinIndex.getComponent(from, q) * 16; for (let c = 0; c < 16; c++) e[c] += bones[o + c] * w; } }
        M.premultiply(toRoot).multiply(caseMesh.bindMatrix); N.setFromMatrix4(M);
        v.fromBufferAttribute(at.position, from).applyMatrix4(M).toArray(put.position, to * 3);
        v.fromBufferAttribute(at.normal, from).applyMatrix3(N).normalize().toArray(put.normal, to * 3);
        v.fromBufferAttribute(at.tangent, from).applyMatrix3(N).normalize().toArray(put.tangent, to * 4); put.tangent[to * 4 + 3] = at.tangent.getW(from);
        for (const k of ['uv', 'cloth', 'plain']) for (let c = 0; c < at[k].itemSize; c++) put[k][to * at[k].itemSize + c] = at[k].getComponent(from, c);
      }
      for (const k in put) geo.setAttribute(k, new THREE.BufferAttribute(put[k], at[k].itemSize)); geo.setIndex(index);
      if (trimMat !== clothMat) { geo.addGroup(0, idxOuter.length, 0); geo.addGroup(idxOuter.length, idxRim.length, 1); }
      mesh(geo, trimMat !== clothMat ? [clothMat, trimMat] : clothMat, 'case', clothMat.userData.book);
    }
    B.multiplyMatrices(home, pageFrame.matrixWorld);
    {
      const ROWS = Math.min(14, N_LEAF - 1), S = [0, 0.004, 0.012, 0.03, 0.07, 0.15, 0.3, 0.55, 0.8, 1].map((f) => f * LEAF_W), pos = [], nor = [], uv = [], index = [];
      const point = (i, s) => { const p = api.sheet(i); let c = 1; while (c < p.length - 1 && p[c][2] < s) c++; const a = p[c - 1], b = p[c], t = Math.min(1, Math.max(0, (s - a[2]) / (b[2] - a[2]))); return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; };
      const lines = []; for (let r = 0; r <= ROWS; r++) { const run = r / ROWS * N_LEAF, i = Math.min(N_LEAF - 2, Math.max(0, Math.floor(run - 0.5))), t = run - 0.5 - i, a = S.map((s) => point(i, s)), b = S.map((s) => point(i + 1, s)); lines.push(a.map(([x, y], c) => [x + (b[c][0] - x) * t, y + (b[c][1] - y) * t])); }
      const put = (x, y, z, nx, ny, nz, u, w) => { v.set(x, y, z).applyMatrix4(B); pos.push(v.x, v.y, v.z); v.set(nx, ny, nz).transformDirection(B); nor.push(v.x, v.y, v.z); uv.push(u, w); return pos.length / 3 - 1; };
      const face = (rows, cols, at) => { const o = pos.length / 3; for (let r = 0; r <= rows; r++) for (let c = 0; c <= cols; c++) at(r, c); for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) { const a = o + r * (cols + 1) + c, d = a + cols + 1; index.push(a, a + 1, d, a + 1, d + 1, d); } };
      for (const [z, nz] of [[Z0, -1], [Z1, 1]]) face(ROWS, S.length - 1, (r, c) => put(...lines[r][c], z, 0, 0, nz, S[c] / LEAF_W, r / ROWS));
      face(ROWS, 1, (r, c) => { const l = lines[r], p = l[S.length - 1], q = l[S.length - 2], d = Math.hypot(p[0] - q[0], p[1] - q[1]) || 1; put(...p, c ? Z1 : Z0, (p[0] - q[0]) / d, (p[1] - q[1]) / d, 0, c, r / ROWS); });
      for (let q = 0; q < index.length; q += 3) {
        const [a, b, c] = [index[q] * 3, index[q + 1] * 3, index[q + 2] * 3], ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], wx = pos[c] - pos[a], wy = pos[c + 1] - pos[a + 1], wz = pos[c + 2] - pos[a + 2];
        if ((uy * wz - uz * wy) * nor[a] + (uz * wx - ux * wz) * nor[a + 1] + (ux * wy - uy * wx) * nor[a + 2] < 0) { const t = index[q + 1]; index[q + 1] = index[q + 2]; index[q + 2] = t; }
      }
      const geo = new THREE.BufferGeometry(); for (const [k, a, n] of [['position', pos, 3], ['normal', nor, 3], ['uv', uv, 2]]) geo.setAttribute(k, new THREE.Float32BufferAttribute(a, n)); geo.setIndex(index);
      mesh(geo, edgeMaterial(true), 'edges', { edge: edgeMat.map ?? WHITE, tint: edgeMat.color, leaves: N_LEAF });
    }
    const band = new THREE.BufferGeometry(); for (const k of ['position', 'normal', 'uv']) band.setAttribute(k, new THREE.BufferAttribute(bandGeo.attributes[k].array.slice(), bandGeo.attributes[k].itemSize)); band.setIndex(bandGeo.index); band.applyMatrix4(B);
    mesh(band, bandMaterial(), 'headbands', bandOwn);
    return out;
  }
  const paper = () => [...draws.map((d) => d.faces.mat), ...pages.flatMap((p) => [p.recto, p.verso])];
  /** For finding out what one is looking at: cloth red, lining blue, rims cyan, rectos green, versos yellow, edges magenta. */
  function codeSurfaces() {
    const flat = (m, hex) => { m.map = m.map ? WHITE : null; m.emissiveNode = null; m.color.setHex(hex); m.needsUpdate = true; return m; };
    [0xdd2222, 0x2255ee, 0x00cccc].forEach((c, i) => flat(caseMesh.material[i], c));
    for (const p of pages) { flat(p.recto, 0x22cc22); flat(p.verso, 0xdddd22); } for (const d of draws) { flat(d.faces.mat, 0x116611); d.walls.mat.colorNode = T.vec3(0.87, 0.13, 0.87); d.walls.mat.needsUpdate = true; }
    log('[bookRig] surfaces colour-coded'); return true;
  }
  function dispose() {
    setSpreadSource(null);
    root.traverse((o) => { if (o.geometry) o.geometry.dispose(); }); caseMesh.skeleton.dispose();
    for (const m of [...paper(), ...draws.map((d) => d.walls.mat), inlayMat, mullMat, bandMat]) m?.dispose();
    for (const s of sets) s.tex.dispose();
  }

  setOpen(0);
  const SEATED_T = (() => { let hi = 0; const v = new THREE.Vector3(); caseFrame.updateMatrixWorld(true); for (const b of caseBones) { caseFrame.worldToLocal(b.getWorldPosition(v)); hi = Math.max(hi, v.y); } return hi; })();
  {
    const v = new THREE.Vector3(); pageFrame.updateMatrixWorld(true);
    headGap = Math.max(0, pageFrame.worldToLocal(caseBones[B_FRONT].getWorldPosition(v)).y - BOARD_TH - 2 * BLOCK_H);
    refreshCloth(); const A = spineAt(0), ax = A.x, ay = A.y, B = spineAt(1), ratio = Math.min(0.999, Math.hypot(B.x - ax, B.y - ay) / ((S_GROOVE_F - S_GROOVE_B) * FOLD_SPAN));
    let t = 1; for (let it = 0; it < 12; it++) t = Math.min(Math.PI, Math.max(1e-3, t - (Math.sin(t) - ratio * t) / ((Math.cos(t) - ratio) || 1e-6)));
    thetaD = 2 * t; poseAll();
  }
  log(`[bookRig] ${N_LEAF} leaves, ${casePos.length / 3} vertices in the case`);
  const api = {
    root, body, caseMesh, caseBones, mull,
    leafField: { draws, pages },
    setOpen, setPage, poseTurn, riffle, prepare, setSpreadSource, setSpreadTextures, layFlat, seatBox, still, pageAt, inked, dispose,
    pageMaterials: paper, edgeMaterial: edgeMat, codeSurfaces,
    frames: { caseFrame, pageFrame },
    metrics: {
      HALF_T, HALF_H, BOARD_LEN, BOARD_TH, JOINT_X, LIP, SPINE_D, U_JOINT, S_END, S_BEND0, S_BEND1, LEAF_W, LEAF_H, LEAF_TH, PITCH,
      BLOCK_H, PAGE_R, N_LEAF, split, openSign, SEATED_T, caseVerts: casePos.length / 3, caseBoneCount: caseBones.length,
    },
    get spreadCount() { return source ? source.count : 0; },
    get openAmount() { return openK; },
    get page() { return page; },
    get maxPage() { return maxPage(); },
    /** Leaf i as it is drawn: [[x, y, arc length], ...] in the plane across the spine, metres. For tests. */
    sheet: (i) => { const set = drawnIn[i], o0 = drawnRow[i] * set.w * 4; return set.cols.map((s, c) => [set.data[o0 + c * 4], set.data[o0 + c * 4 + 1], s]); },
    probe: () => ({
      centre: split + page, air: airborne(), turnPhase, openSide, joints: { back: B_BACK, front: B_FRONT }, caseState: { ...caseState }, headGap, thetaD, archW: arch.w, R_BEND, FOLD_UP,
      body: [...body.position.toArray(), ...body.quaternion.toArray()], open: open.used, fine: fine.used, coarse: coarse.used,
      lining: (i) => { const p = facePt(i, { x: 0, y: 0 }); return [p.x, p.y]; }, outer: (i) => { const p = outerPt(i, { x: 0, y: 0 }); return [p.x, p.y]; },
      fold: (u) => { const q = foldAt(u); return [q.x, q.y]; }, mull: () => Array.from(_mp),
      cs: { GB: I_GROOVE_B, GF0: I_GROOVE_F0, GF1: I_GROOVE_F1, n: CS.length },
    }),
  };
  return api;
}
