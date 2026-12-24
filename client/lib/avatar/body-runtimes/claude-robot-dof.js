const D = Math.PI / 180;

export const LEG_JOINTS = [
    { bone: 'UpperLeg', type: 'ball', range: { x: [-98, 23], z: [-14, 44], y: [-40, 40] },
      coupled: {
          x: [-98, -95, -90, -85, -80, -77.5, -75, -72.5, -70, -67.5, 0, 5, 10, 15, 20, 23],
          zmin: [-0.5, -1.5, -3, -5, -7.5, -9.25, -10.75, -12.5, -14, -14, -14, -14, -14, -14, -14, -14],
          zmax: [21, 21.5, 22.75, 25.5, 28, 29, 29.75, 30.75, 30.75, 44, 44, 40.75, 34.5, 28.5, 23, 19.5],
          z: [0, 15, 19.5, 23, 30, 37.5, 44],
          ymin: [-40, -40, -31.75, -21.25, -14, -9.25, -5.5],
      } },
    { bone: 'LowerLeg', type: 'hinge', axis: [1, 0, 0], range: [0, 112] },
    { bone: 'Foot', type: 'cardan', noTwist: [0, 1, 0], range: { x: [-26.9, 30.9], z: [-14.9, 14.9] },
      coupled: {
          x: [-26.9, -26.4, -25.9, -22.9, 28.15, 28.4, 28.9, 29.9, 30.4, 30.9],
          zmin: [-3.75, -6.25, -8.25, -14.9, -14.9, -14.5, -11.5, -7.25, -4.75, -3],
          zmax: [10.5, 13.25, 14.9, 14.9, 14.9, 14, 12.5, 8.5, 6.5, 4.5],
      } },
    { bone: 'Toes', type: 'hinge', axis: [1, 0, 0], range: [-41, 0] },
];

const lerpTable = (xs, ys, x) => {
    if (x <= xs[0]) return ys[0];
    for (let i = 1; i < xs.length; i++) {
        if (x <= xs[i]) return ys[i - 1] + (ys[i] - ys[i - 1]) * (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
    }
    return ys[ys.length - 1];
};

function twistAbout(q, a, out) {
    const p = q.x * a[0] + q.y * a[1] + q.z * a[2];
    out.set(a[0] * p, a[1] * p, a[2] * p, q.w);
    const n = Math.hypot(out.x, out.y, out.z, out.w);
    if (n < 1e-9) out.set(0, 0, 0, 1); else out.set(out.x / n, out.y / n, out.z / n, out.w / n);
    return out;
}

const HEAD_RANGE = { pan: [-60, 60], x: [-30, 30], z: [-11, 11] };
const SPINE_RANGE = { x: [-25, 25], z: [-15, 15], y: [-20, 20] };

export function rehomeBody(vrm, stats) {
    const THREE = globalThis.THREE;
    const H = vrm.humanoid, B = (n) => H.getNormalizedBoneNode(n);
    const e = new THREE.Euler();
    const note = (k, q) => { if (stats) stats[k] = Math.max(stats[k] || 0, 2 * Math.acos(Math.min(1, Math.abs(q.w))) / D); };
    const spine = B('spine'), chest = B('chest'), upper = B('upperChest');
    if (spine) {
        for (const n of [chest, upper]) {
            if (!n) continue;
            note('rehome_' + n.name, n.quaternion);
            spine.quaternion.multiply(n.quaternion);
            n.quaternion.identity();
        }
        e.setFromQuaternion(spine.quaternion, 'XZY');
        e.x = Math.min(SPINE_RANGE.x[1], Math.max(SPINE_RANGE.x[0], e.x / D)) * D;
        e.z = Math.min(SPINE_RANGE.z[1], Math.max(SPINE_RANGE.z[0], e.z / D)) * D;
        e.y = Math.min(SPINE_RANGE.y[1], Math.max(SPINE_RANGE.y[0], e.y / D)) * D;
        spine.quaternion.setFromEuler(e);
    }
    for (const side of ['left', 'right']) {
        const sh = B(side + 'Shoulder'), ua = B(side + 'UpperArm');
        if (!sh || !ua) continue;
        note('rehome_' + side + 'Shoulder', sh.quaternion);
        ua.quaternion.premultiply(sh.quaternion);
        sh.quaternion.identity();
    }
    const neck = B('neck'), head = B('head');
    if (neck && head) {
        const R = neck.quaternion.clone().multiply(head.quaternion);
        e.setFromQuaternion(R, 'YXZ');
        const pan = Math.min(HEAD_RANGE.pan[1], Math.max(HEAD_RANGE.pan[0], e.y / D)) * D;
        const nod = Math.min(HEAD_RANGE.x[1], Math.max(HEAD_RANGE.x[0], e.x / D)) * D;
        const roll = Math.min(HEAD_RANGE.z[1], Math.max(HEAD_RANGE.z[0], e.z / D)) * D;
        neck.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), pan);
        head.quaternion.setFromEuler(e.set(nod, 0, roll, 'XZY'));
    }
}

export function applyHardwareDOF(vrm, joints, stats) {
    const THREE = globalThis.THREE;
    const H = vrm.humanoid;
    const tw = new THREE.Quaternion(), e = new THREE.Euler(), clampDeg = (v, r) => Math.min(r[1], Math.max(r[0], v / D)) * D;
    for (const side of ['left', 'right']) {
        const m = side === 'left' ? 1 : -1;
        for (const j of joints) {
            const node = H.getNormalizedBoneNode(side + j.bone);
            if (!node) continue;
            const q = node.quaternion;
            const before = q.clone();
            if (j.type === 'hinge') {
                twistAbout(q, j.axis, tw);
                let ang = 2 * Math.atan2(tw.x * j.axis[0] + tw.y * j.axis[1] + tw.z * j.axis[2], tw.w);
                if (ang > Math.PI) ang -= 2 * Math.PI;
                q.setFromAxisAngle(new THREE.Vector3(...j.axis), clampDeg(ang, j.range));
            } else if (j.type === 'cardan') {
                twistAbout(q, j.noTwist, tw);
                q.multiply(tw.invert());
                e.setFromQuaternion(q, 'XZY');
                e.x = clampDeg(e.x, j.range.x);
                e.z = clampDeg(e.z, m > 0 ? j.range.z : [-j.range.z[1], -j.range.z[0]]);
                if (j.coupled) {
                    const c = j.coupled, x = e.x / D;
                    const z = Math.min(lerpTable(c.x, c.zmax, x), Math.max(lerpTable(c.x, c.zmin, x), m * e.z / D));
                    e.z = m * z * D;
                }
                e.y = 0;
                q.setFromEuler(e);
            } else if (j.type === 'ball') {
                e.setFromQuaternion(q, 'XZY');
                const r = j.range, c = j.coupled, cl = (v, rr) => Math.min(rr[1], Math.max(rr[0], v));
                const x = cl(e.x / D, r.x);
                let z = cl(m * e.z / D, r.z), y = cl(m * e.y / D, r.y);
                if (c) {
                    z = cl(z, [lerpTable(c.x, c.zmin, x), lerpTable(c.x, c.zmax, x)]);
                    y = Math.max(y, lerpTable(c.z, c.ymin, z));
                }
                e.x = x * D;
                e.z = m * z * D;
                e.y = m * y * D;
                q.setFromEuler(e);
            }
            if (stats) {
                const d = 2 * Math.acos(Math.min(1, Math.abs(before.dot(q)))) / D;
                const k = side + j.bone;
                stats[k] = Math.max(stats[k] || 0, d);
            }
        }
        const hs = _legs.get(vrm)?.[side], thigh = hs && H.getNormalizedBoneNode(side + 'UpperLeg');
        if (thigh) hipSolve(thigh.quaternion, hs);
    }
}

const _legs = new WeakMap();

export function setupLegDOF(vrm) {
    const THREE = globalThis.THREE;
    if (_legs.has(vrm)) {
        console.warn('[robot_dof] setupLegDOF: called twice for this VRM: the first record is kept (the stages\' rests are read once, at load)');
        return _legs.get(vrm);
    }
    const hum = vrm.humanoid, posed = [];
    for (const n of ['hips', 'leftUpperLeg', 'rightUpperLeg']) {
        const node = hum?.getRawBoneNode?.(n), r = hum?.rawRestPose?.[n]?.rotation;
        if (!node || !r) continue;
        const q = new THREE.Quaternion(r[0], r[1], r[2], r[3]).invert().multiply(node.quaternion);
        const deg = 2 * Math.atan2(Math.hypot(q.x, q.y, q.z), Math.abs(q.w)) / D;
        if (deg > 1e-3) posed.push(`${n} ${deg.toFixed(3)}`);
    }
    if (posed.length) {
        console.warn(`[robot_dof] setupLegDOF: the VRM was posed and updated before it (the raw ${posed.join(', ')} deg off its rest): ` +
            'the hip stages\' rests read now are wrong; call setupLegDOF at load, before anything poses the VRM');
    }
    vrm.scene.updateMatrixWorld(true);
    const mgr = vrm.nodeConstraintManager, st = {};
    const S = vrm.scene.getWorldQuaternion(new THREE.Quaternion()).invert();
    const inVrm = (o) => S.clone().multiply(o.getWorldQuaternion(new THREE.Quaternion()));
    const axis = (q, x, y, z) => { const u = new THREE.Vector3(x, y, z).applyQuaternion(q); return vunit([u.x, u.y, u.z]); };
    for (const side of ['left', 'right']) {
        st[side] = null;
        const pitch = vrm.scene.getObjectByName(side + 'HipPitch') || null, swing = vrm.scene.getObjectByName(side + 'HipSwing') || null;
        if (!pitch || !swing || swing.parent !== pitch || !pitch.parent) continue;
        let removed = 0;
        if (mgr) {
            for (const c of [...mgr.constraints]) {
                if (c.destination !== pitch && c.destination !== swing) continue;
                if (mgr.deleteConstraint) mgr.deleteConstraint(c); else mgr.constraints.delete(c);
                removed++;
            }
        }
        const Pp = inVrm(pitch.parent), Ps = inVrm(pitch), Ws = inVrm(swing);
        const XP = axis(Ps, 1, 0, 0), ZR = axis(Ps, 0, 0, 1), d0 = axis(Ws, 0, 1, 0);
        const up = vrm.humanoid?.getRawBoneNode?.(side + 'UpperLeg'), lo = vrm.humanoid?.getRawBoneNode?.(side + 'LowerLeg');
        let aimDeg = null;
        if (up && lo) {
            const k = lo.getWorldPosition(new THREE.Vector3()).sub(up.getWorldPosition(new THREE.Vector3())).applyQuaternion(S);
            aimDeg = Math.atan2(Math.hypot(...vcross([k.x, k.y, k.z], d0)), vdot([k.x, k.y, k.z], d0)) / D;
        }
        st[side] = { pitch, swing, removed, XP, ZR, d0, A: vdot(XP, d0), B: vdot(XP, vcross(ZR, d0)), aimDeg,
                     leanDeg: Math.asin(Math.min(1, Math.abs(vdot(ZR, d0)))) / D,
                     Lp: pitch.quaternion.clone(), Pp, PpI: Pp.clone().invert(), Ls: swing.quaternion.clone(), Ps, PsI: Ps.clone().invert(),
                     a: 0, b: 0, c: 0 };
    }
    _legs.set(vrm, st);
    return st;
}

function hipSolve(q, s) {
    const THREE = globalThis.THREE;
    const v = new THREE.Vector3(), ax = (u) => v.set(u[0], u[1], u[2]);
    const tv = new THREE.Vector3(s.d0[0], s.d0[1], s.d0[2]).applyQuaternion(q), t = [tv.x, tv.y, tv.z];
    const ph = Math.atan2(s.B, s.A), h = Math.acos(Math.max(-1, Math.min(1, vdot(s.XP, t) / Math.hypot(s.A, s.B))));
    const b1 = wrapPi(ph + h), b2 = wrapPi(ph - h), b = Math.abs(b1) <= Math.abs(b2) ? b1 : b2;
    const off = (w) => { const k = vdot(w, s.XP); return [w[0] - k * s.XP[0], w[1] - k * s.XP[1], w[2] - k * s.XP[2]]; };
    const p1 = off(vrot(s.d0, s.ZR, b)), p2 = off(t);
    const a = Math.hypot(...p1) > 1e-9 && Math.hypot(...p2) > 1e-9 ? Math.atan2(vdot(vcross(p1, p2), s.XP), vdot(p1, p2)) : s.a;
    const Ra = new THREE.Quaternion().setFromAxisAngle(ax(s.XP), a), Rb = new THREE.Quaternion().setFromAxisAngle(ax(s.ZR), b);
    const y = Ra.clone().multiply(Rb).invert().multiply(q);
    s.a = a; s.b = b; s.c = wrapPi(2 * Math.atan2(y.x * s.d0[0] + y.y * s.d0[1] + y.z * s.d0[2], y.w));
    s.pitch.quaternion.copy(s.PpI).multiply(Ra).multiply(s.Pp).multiply(s.Lp);
    s.swing.quaternion.copy(s.PsI).multiply(Rb).multiply(s.Ps).multiply(s.Ls);
}

const LEG_CLEARANCE = { width: 0.072, need: [0.18, 0.23], load: [0.003, 0.006], support: [45, 55], ease: 0.5, jump: 0.25, hold: 90,
    swivel: [0.02, 0.1], level: true,
    pair: [0.02, 0.045], slide: [0.18, 0.6], stance: [0.12, 0.18], steady: 2.7, track: 0.15, stale: 0.1, cond: [0.3, 0.5],
    window: 1 / 30, condRate: 3 };
const _legClear = new WeakMap();

function initLegClearance(vrm) {
    const THREE = globalThis.THREE;
    const H = vrm.humanoid, own = new Map(), pts = {}, M = new THREE.Matrix4(), p = new THREE.Vector3();
    for (const side of ['left', 'right']) {
        for (const b of ['Foot', 'Toes']) { const r = H.getRawBoneNode?.(side + b); if (r) own.set(r, side + b); }
    }
    vrm.scene.traverse((m) => {
        if (!m.isSkinnedMesh) return;
        const g = m.geometry, si = g.attributes.skinIndex, sw = g.attributes.skinWeight, pos = g.attributes.position;
        if (!si || !sw || !pos) return;
        const org = new Map();
        for (let i = 0; i < si.count; i++) {
            let best = -1, bw = -1;
            for (let k = 0; k < 4; k++) { const w = sw.getComponent(i, k); if (w > bw) { bw = w; best = si.getComponent(i, k); } }
            const key = own.get(m.skeleton.bones[best]);
            if (!key) continue;
            let o = org.get(best);
            if (!o) org.set(best, o = new THREE.Vector3().setFromMatrixPosition(M.copy(m.skeleton.boneInverses[best]).invert()));
            p.fromBufferAttribute(pos, i).applyMatrix4(m.bindMatrix).sub(o);
            (pts[key] = pts[key] || []).push(p.x, p.y, p.z);
        }
    });
    const keep = (a) => {
        if (!a) return new Float64Array(0);
        let lo = Infinity;
        for (let i = 1; i < a.length; i += 3) lo = Math.min(lo, a[i]);
        const out = [];
        for (let i = 0; i < a.length; i += 3) if (a[i + 1] < lo + 0.05) out.push(a[i], a[i + 1], a[i + 2]);
        return Float64Array.from(out);
    };
    const mem = { sig: null, vst: null, stale: 0 };
    for (const side of ['left', 'right']) {
        mem[side] = { foot: keep(pts[side + 'Foot']), toes: keep(pts[side + 'Toes']), M: {}, loaded: false, h: null, next: null, last: null,
                      st: false, hist: [], wst: 0, dmax: 0, wc: 1, cap: Infinity };
    }
    return mem;
}

function lowestY(P, q, y0) {
    const r0 = 2 * (q.x * q.y + q.w * q.z), r1 = 1 - 2 * (q.x * q.x + q.z * q.z), r2 = 2 * (q.y * q.z - q.w * q.x);
    let lo = Infinity;
    for (let i = 0; i < P.length; i += 3) { const y = r0 * P[i] + r1 * P[i + 1] + r2 * P[i + 2]; if (y < lo) lo = y; }
    return y0 + lo;
}

export function applyLegClearance(vrm, stats, dt, width = LEG_CLEARANCE.width) {
    const THREE = globalThis.THREE;
    const H = vrm.humanoid, B = (n) => H.getNormalizedBoneNode(n), hips = B('hips');
    if (!hips || !width) return;
    let mem = _legClear.get(vrm);
    if (!mem) _legClear.set(vrm, mem = initLegClearance(vrm));
    const UL = LEG_JOINTS.find((j) => j.bone === 'UpperLeg'), LL = LEG_JOINTS.find((j) => j.bone === 'LowerLeg');
    const FT = LEG_JOINTS.find((j) => j.bone === 'Foot');
    const C = LEG_CLEARANCE;
    const same = (a, b) => !!a && Math.abs(a.dot(b)) > 1 - 1e-12;
    const Qh = hips.quaternion, Qi = Qh.clone().invert(), hp = hips.position;
    const e = new THREE.Euler(), legs = {};
    for (const [side, m] of [['left', 1], ['right', -1]]) {
        const t = B(side + 'UpperLeg'), s = B(side + 'LowerLeg'), f = B(side + 'Foot'), to = B(side + 'Toes');
        if (!t || !s || !f) return;
        const Mm = mem[side].M;
        const input = (k, node) => (same(Mm[k]?.out, node.quaternion) ? Mm[k].in : node.quaternion).clone();
        const qt = input('t', t), qs = input('s', s), qf = input('f', f), qe = to ? to.quaternion.clone() : null;
        const v = f.position.clone().applyQuaternion(qs).add(s.position).applyQuaternion(qt);
        const qF = qt.clone().multiply(qs).multiply(qf), RF = Qh.clone().multiply(qF);
        const ankle = t.position.clone().add(v).applyQuaternion(Qh).add(hp);
        const knee = s.position.clone().applyQuaternion(qt).add(t.position).applyQuaternion(Qh).add(hp);
        const ball = to ? to.position.clone().applyQuaternion(RF).add(ankle) : ankle;
        let lo = lowestY(mem[side].foot, RF, ankle.y);
        if (to) lo = Math.min(lo, lowestY(mem[side].toes, RF.clone().multiply(qe), ball.y));
        legs[side] = { m, t, s, f, to, Mm, qt, qs, qf, qe, qF, v, lo, at: [knee, ankle, ball] };
    }
    const low = Math.min(legs.left.lo, legs.right.lo);
    const sig = [Qh.x, Qh.y, Qh.z, Qh.w, hp.x, hp.y, hp.z];
    for (const L of Object.values(legs)) for (const q of [L.qt, L.qs, L.qf, L.qe]) if (q) sig.push(q.x, q.y, q.z, q.w);
    if (!mem.sig || mem.sig.length !== sig.length || sig.some((x, i) => x !== mem.sig[i])) {
        mem.sig = sig;
        const dtv = dt > 0 ? dt : 1 / 30;
        const lat = legs.left.t.position.clone().sub(legs.right.t.position).applyQuaternion(Qh);
        const lh = Math.hypot(lat.x, lat.z), tgt = lh > 0.25 * lat.length() ? [lat.x / lh, lat.z / lh] : null;
        const gap = tgt ? (legs.left.at[1].x - legs.right.at[1].x) * tgt[0] + (legs.left.at[1].z - legs.right.at[1].z) * tgt[1] : 0;
        const wide = C.need ? smooth(C.need[0], C.need[1], gap) : 0;
        const rot = (u, a) => [u[0] * Math.cos(a) - u[1] * Math.sin(a), u[0] * Math.sin(a) + u[1] * Math.cos(a)];
        const Q = {};
        for (const [side, L] of Object.entries(legs)) {
            const S = mem[side], up = L.lo - low, tg = tgt && [L.m * tgt[0], L.m * tgt[1]];
            const vr = L.v.clone().applyQuaternion(Qh), hang = Math.acos(Math.max(-1, Math.min(1, -vr.y / vr.length()))) / D;
            const wd = width * (1 - wide * (1 - smooth(C.support[0], C.support[1], hang)));
            const st = S.last ? L.at.map((p, i) => p.distanceTo(S.last[i])) : [0, 0, 0];
            const moved = st[1] > C.jump ? Infinity : Math.min(2 * st[0], st[1], st[2]);
            let k = S.hist.length - 1, span = dtv;
            while (k > 0 && span < 0.9 * (C.window || 0)) span += S.hist[k--].dt;
            const H0 = S.hist[k], vel = H0 ? [1, 2].map((i) => L.at[i].clone().sub(H0.at[i]).divideScalar(span)) : null;
            S.hist.push({ dt: dtv, at: L.at, vel });
            if (k > 0) S.hist.splice(0, k);
            const prev = S.last;
            S.last = L.at;
            S.cap = C.condRate ? S.wc + C.condRate * dtv : Infinity;
            if (!S.next) S.next = tg ? [wd * tg[0], wd * tg[1]] : [width * L.m, 0];
            Q[side] = { S, up, tg, hang, wd, moved, vel, pw: H0 ? H0.vel : null, span, prev, dev: Infinity };
        }
        if (C.stance) {
            let vw = null, nw = 0;
            for (const q of Object.values(Q)) {
                const pv = q.pw;
                if (!q.vel || !pv || q.hang > C.support[1]) continue;
                const ch = [q.vel[0].distanceTo(pv[0]), q.vel[1].distanceTo(pv[1])], j = ch[0] <= ch[1] ? 0 : 1;
                if (ch[j] > C.steady * q.span) continue;
                if (!(q.up <= (q.S.loaded ? C.load[1] : C.load[0]) || q.S.st)) continue;
                if (mem.vst && mem.stale < C.stale && q.vel[j].distanceTo(mem.vst) > C.track) continue;
                vw = vw ? vw.add(q.vel[j]) : q.vel[j].clone();
                nw++;
            }
            if (nw) {
                vw.divideScalar(nw);
                if (!mem.vst || mem.stale >= C.stale) mem.vst = vw;
                else mem.vst.lerp(vw, 1 - Math.pow(0.5, dtv * 30));
                mem.stale = 0;
            } else mem.stale += dtv;
        }
        for (const q of Object.values(Q)) {
            const S = q.S;
            const hgt = S.loaded ? q.up <= C.load[1] && q.hang <= C.support[1] : q.up <= C.load[0] && q.hang <= C.support[0];
            let stn = false;
            if (C.stance && mem.vst && q.vel) {
                q.dev = Math.min(q.vel[0].distanceTo(mem.vst), q.vel[1].distanceTo(mem.vst));
                stn = S.loaded ? q.dev <= C.stance[1] && q.hang <= C.support[1] : q.dev <= C.stance[0] && q.hang <= C.support[0];
            }
            S.st = stn;
            S.loaded = hgt || stn;
            S.wst = C.stance && Number.isFinite(q.dev) ? (1 - smooth(C.stance[1], 2 * C.stance[1], q.dev)) * (1 - smooth(C.support[0], C.support[1], q.hang)) : 0;
        }
        let rel = 0;
        if (Q.left.prev && Q.right.prev) {
            rel = Math.min(...[1, 2].map((i) => {
                const d = legs.left.at[i].clone().sub(legs.right.at[i]).sub(Q.left.prev[i].clone().sub(Q.right.prev[i]));
                return Math.hypot(d.x, d.z);
            }));
        }
        for (const [side, q] of Object.entries(Q)) {
            const S = q.S, tg = q.tg, oq = Q[side === 'left' ? 'right' : 'left'];
            let h = S.next.slice(), pair = 0, slid = 0;
            if (!S.loaded) S.dmax = 0;
            else if (tg) S.dmax = Math.max(S.dmax || 0, q.wd - Math.hypot(h[0], h[1]));
            if (tg && !S.loaded) {
                if (C.pair && oq.S.loaded && oq.tg) {
                    const short = Math.min(oq.wd, Math.max(0, oq.wd - (oq.S.next[0] * oq.tg[0] + oq.S.next[1] * oq.tg[1])));
                    pair = short * smooth(C.pair[0], C.pair[1], short) * (1 - smooth(C.support[0], C.support[1], q.hang));
                }
                const wd = q.wd + pair;
                const dx = wd * tg[0] - h[0], dz = wd * tg[1] - h[1], n = Math.hypot(dx, dz), c = C.ease * q.moved;
                h = n > c ? [h[0] + dx * c / n, h[1] + dz * c / n] : [wd * tg[0], wd * tg[1]];
                const a = Math.atan2(h[0] * tg[1] - h[1] * tg[0], h[0] * tg[0] + h[1] * tg[1]), lim = C.hold * D;
                if (Math.hypot(h[0], h[1]) > 1e-9 && Math.abs(a) > lim) h = rot(h, a - Math.sign(a) * lim);
            } else if (tg && C.slide && S.loaded && Number.isFinite(q.moved)) {
                const deficit = Math.max(0, q.wd - Math.hypot(h[0], h[1]));
                if (deficit > 0) {
                    const two = oq.S.loaded, dv = Number.isFinite(q.dev) ? q.dev * dtv : (two ? rel : 0);
                    const ns = two ? Math.min(rel, dv) - C.slide[0] * dtv : dv - C.slide[1] * dtv;
                    slid = smooth(C.pair[0], C.pair[1], S.dmax) * Math.min(deficit, C.ease * Math.min(q.moved, Math.max(0, ns)));
                    if (slid > 0) h = [h[0] + slid * tg[0], h[1] + slid * tg[1]];
                }
            }
            S.h = h;
        }
    }
    const kx = new THREE.Vector3(...LL.axis), ex = new THREE.Vector3(1, 0, 0), ez = new THREE.Vector3(0, 0, 1);
    const solve = (L, T, sw) => {
        const a = L.s.position, b = L.f.position;
        const P = a.y * b.y + a.z * b.z, Q = a.z * b.y - a.y * b.z;
        const c = (T.lengthSq() - a.lengthSq() - b.lengthSq() - 2 * a.x * b.x) / (2 * Math.hypot(P, Q));
        const k = Math.min(LL.range[1] * D, Math.max(LL.range[0] * D, Math.atan2(Q, P) + Math.acos(Math.max(-1, Math.min(1, c)))));
        const qs = new THREE.Quaternion().setFromAxisAngle(kx, k);
        const w = b.clone().applyQuaternion(qs).add(a);
        const u = T.clone().normalize();
        const q1 = new THREE.Quaternion().setFromUnitVectors(w.clone().applyQuaternion(L.qt).normalize(), u).multiply(L.qt);
        const X1 = ex.clone().applyQuaternion(q1), Fz = ez.clone().applyQuaternion(L.qF);
        const Cc = X1.dot(u) * Fz.dot(u), Ac = X1.dot(Fz) - Cc, Bc = u.clone().cross(X1).dot(Fz), R = Math.hypot(Ac, Bc);
        let psi = 0;
        if (R > 1e-9) {
            const ph = Math.atan2(Bc, Ac), g = -Cc / R;
            if (g >= 1) psi = ph;
            else if (g <= -1) psi = ph + Math.PI;
            else { const p1 = wrapPi(ph + Math.acos(g)), p2 = wrapPi(ph - Math.acos(g)); psi = Math.abs(p1) <= Math.abs(p2) ? p1 : p2; }
        }
        const cnd = Fz.clone().cross(u).length(), wc = C.cond ? Math.min(smooth(C.cond[0], C.cond[1], cnd), L.cap ?? Infinity) : 1;
        psi = wrapPi(psi) * sw * wc;
        return { qt: new THREE.Quaternion().setFromAxisAngle(u, psi).multiply(q1), qs, u, w, psi, T, cnd, wc };
    };
    const inTable = (q, m) => {
        e.setFromQuaternion(q, 'XZY');
        const x = e.x / D, z = m * e.z / D, y = m * e.y / D, r = UL.range, cp = UL.coupled, tol = 1e-6;
        if (x < r.x[0] - tol || x > r.x[1] + tol || z < r.z[0] - tol || z > r.z[1] + tol || y < r.y[0] - tol || y > r.y[1] + tol) return false;
        return !cp || (z >= lerpTable(cp.x, cp.zmin, x) - tol && z <= lerpTable(cp.x, cp.zmax, x) + tol && y >= lerpTable(cp.z, cp.ymin, z) - tol);
    };
    for (const [side, L] of Object.entries(legs)) {
        const S = mem[side], o = new THREE.Vector3(S.h[0], 0, S.h[1]).applyQuaternion(Qi);
        const sw = C.swivel ? Math.max(1 - smooth(C.swivel[0], C.swivel[1], L.lo - low), S.wst || 0) : 1;
        const at = (s) => solve(L, o.clone().multiplyScalar(s).add(L.v), sw);
        L.o = o;
        L.sw = sw;
        L.cap = S.cap;
        let sol = at(1);
        L.se = 1;
        if (S.loaded && !inTable(sol.qt, L.m)) {
            let lo = 0, hi = 1;
            for (let i = 0; i < 16; i++) { const mid = 0.5 * (lo + hi); if (inTable(at(mid).qt, L.m)) lo = mid; else hi = mid; }
            L.se = lo;
            sol = at(lo);
        }
        L.t.quaternion.copy(sol.qt);
        L.s.quaternion.copy(sol.qs);
        L.wc = sol.wc;
    }
    applyHardwareDOF(vrm, [UL, LL]);
    const sole = (L) => {
        const n = new THREE.Vector3(0, -1, 0).applyQuaternion(L.qF).applyQuaternion(L.t.quaternion.clone().multiply(L.s.quaternion).invert());
        L.f.quaternion.setFromEuler(e.set(Math.atan2(-n.z, -n.y), 0, Math.asin(Math.max(-1, Math.min(1, n.x))), 'XZY'));
    };
    for (const L of Object.values(legs)) sole(L);
    applyHardwareDOF(vrm, [FT]);
    if (C.level !== false) {
        const upH = new THREE.Vector3(0, 1, 0).applyQuaternion(Qi);
        const lowNow = (L, side) => {
            const RF = Qh.clone().multiply(L.t.quaternion).multiply(L.s.quaternion).multiply(L.f.quaternion);
            const ankle = L.f.position.clone().applyQuaternion(L.s.quaternion).add(L.s.position).applyQuaternion(L.t.quaternion)
                .add(L.t.position).applyQuaternion(Qh).add(hp);
            let y = lowestY(mem[side].foot, RF, ankle.y);
            if (L.to) y = Math.min(y, lowestY(mem[side].toes, RF.clone().multiply(L.qe), L.to.position.clone().applyQuaternion(RF).add(ankle).y));
            return y;
        };
        let R = -Infinity, lifted = false;
        for (const [side, L] of Object.entries(legs)) { L.rise = lowNow(L, side) - L.lo; if (mem[side].loaded) R = Math.max(R, L.rise); }
        for (const [side, L] of Object.entries(legs)) {
            L.lift = 0;
            if (!Number.isFinite(R) || (R - L.rise) * L.sw <= 1e-4) continue;
            const T0 = L.o.clone().multiplyScalar(L.se).add(L.v), atL = (x) => solve(L, T0.clone().addScaledVector(upH, x), L.sw);
            let lift = (R - L.rise) * L.sw, sol = atL(lift);
            if (!inTable(sol.qt, L.m)) {
                if (!inTable(atL(0).qt, L.m)) continue;
                let lo = 0, hi = 1;
                for (let i = 0; i < 16; i++) { const mid = 0.5 * (lo + hi); if (inTable(atL(lift * mid).qt, L.m)) lo = mid; else hi = mid; }
                lift *= lo;
                sol = atL(lift);
            }
            L.t.quaternion.copy(sol.qt);
            L.s.quaternion.copy(sol.qs);
            L.wc = sol.wc;
            L.lift = lift;
            lifted = true;
        }
        if (lifted) {
            applyHardwareDOF(vrm, [UL, LL]);
            for (const L of Object.values(legs)) if (L.lift) sole(L);
            applyHardwareDOF(vrm, [FT]);
        }
    }
    for (const [side, L] of Object.entries(legs)) {
        const S = mem[side], kk = S.loaded ? L.se : 1;
        S.next = [S.h[0] * kk, S.h[1] * kk];
        S.wc = L.wc;
        L.Mm.t = { in: L.qt, out: L.t.quaternion.clone() };
        L.Mm.s = { in: L.qs, out: L.s.quaternion.clone() };
        L.Mm.f = { in: L.qf, out: L.f.quaternion.clone() };
        if (stats) {
            const k = side + 'LegClearance';
            stats[k] = Math.max(stats[k] || 0, 2 * Math.acos(Math.min(1, Math.abs(L.qt.dot(L.t.quaternion)))) / D);
        }
    }
}

const B2T = (v) => [v[0], v[2], -v[1]];          // Blender (Z up, facing -Y, left +X) -> VRM / three (Y up, facing +Z)
const vdot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vcross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const vunit = (a) => { const n = Math.hypot(a[0], a[1], a[2]); return [a[0] / n, a[1] / n, a[2] / n]; };
const vrot = (v, k, t) => {
    const c = Math.cos(t), s = Math.sin(t), kv = vcross(k, v), kd = vdot(k, v) * (1 - c);
    return [v[0] * c + kv[0] * s + k[0] * kd, v[1] * c + kv[1] * s + k[1] * kd, v[2] * c + kv[2] * s + k[2] * kd];
};
const rotX = (v, a) => [v[0], v[1] * Math.cos(a) - v[2] * Math.sin(a), v[1] * Math.sin(a) + v[2] * Math.cos(a)];
const smooth = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
const wrapPi = (a) => a - 2 * Math.PI * Math.floor((a + Math.PI) / (2 * Math.PI));

export const ARM = (() => {
    const S = [165.0, -28.0, 1337.0], E = [199.0, -46.5, 1069.0], W = [234.5, -50.0, 811.0];
    const Ub = vunit([E[0] - S[0], E[1] - S[1], E[2] - S[2]]), FAb = vunit([W[0] - E[0], W[1] - E[1], W[2] - E[2]]);
    const RYb = vunit(vcross([1, 0, 0], Ub));
    const XEb = vunit(vcross(Ub, [0, 1, 0]));
    const U = B2T(Ub), RY = vunit(B2T(RYb)), X = [1, 0, 0], nRY = [-RY[0], -RY[1], -RY[2]];
    const k = vunit(vcross(U, X)), t = Math.acos(Math.min(1, vdot(U, X)));
    return {
        U, RY, nRY,
        XF: vrot(B2T(XEb.map((c) => -c)), k, t),
        FA: vrot(B2T(FAb), k, t),
        rollT: Math.atan2(vdot(vcross(U, X), nRY), vdot(U, X)),
        pitch: [-150, 60], roll: [-0.5, 110], twist: [-90, 90], flex: [0, 135], wristRoll: [-90, 90],
        wristFlex: [-70, 70], wristDev: [-12, 12],
        wristCoupled: [
            { flexion: -70, dev_min: -3, dev_max: 12 }, { flexion: -68, dev_min: -5, dev_max: 12 },
            { flexion: -66, dev_min: -5, dev_max: 12 }, { flexion: -65, dev_min: -7, dev_max: 12 },
            { flexion: -64, dev_min: -7, dev_max: 12 }, { flexion: -62, dev_min: -9, dev_max: 12 },
            { flexion: -61, dev_min: -12, dev_max: 12 }, { flexion: -60, dev_min: -12, dev_max: 12 },
        ],
        wristLimit: { turn: 25, jump: 90 },
        pitchRate: 360,
        hang: { rollMin: 0, twistMin: -52, flex: [12, 20], roll: [20, 30] },
    };
})();

const _arms = new WeakMap();

function applyArmClearance(vrm, deg = 8) {
    const THREE = globalThis.THREE;
    const H = vrm.humanoid, z = new THREE.Vector3(0, 0, 1), dir = new THREE.Vector3(), q = new THREE.Quaternion();
    for (const [side, sg] of [['left', 1], ['right', -1]]) {
        const ua = H.getNormalizedBoneNode(side + 'UpperArm');
        if (!ua) continue;
        dir.set(sg, 0, 0).applyQuaternion(ua.quaternion);
        const w = smooth(0.5, 0.95, -dir.y);
        if (w > 0) ua.quaternion.premultiply(q.setFromAxisAngle(z, sg * deg * D * w));
    }
}

export function initArmDOF(vrm, hinges) {
    const THREE = globalThis.THREE;
    if (_arms.has(vrm)) {
        console.warn('[robot_dof] initArmDOF: called twice for this VRM: the first record is kept (the arm\'s and wrist\'s stage rests are read once, at load)');
        return _arms.get(vrm);
    }
    vrm.scene.updateMatrixWorld(true);
    const st = {}, mgr = vrm.nodeConstraintManager;
    for (const side of ['left', 'right']) {
        const helper = vrm.scene.getObjectByName(side + 'ShoulderPitch') || null;
        let removed = 0;
        if (helper && mgr) {
            for (const c of [...mgr.constraints]) {
                if (c.destination !== helper) continue;
                if (mgr.deleteConstraint) mgr.deleteConstraint(c); else mgr.constraints.delete(c);
                removed++;
            }
        }
        const P = helper ? helper.parent.getWorldQuaternion(new THREE.Quaternion()) : null;
        st[side] = { phi: 0, helper, removed, Lrest: helper ? helper.quaternion.clone() : null, P, Pinv: P ? P.clone().invert() : null };
        st[side].wrist = initWrist(vrm, side);
    }
    const WL = st.left && st.left.wrist, WR = st.right && st.right.wrist;
    if (WL) { WL.sgnA = 1; WL.sgnD = 1; }
    if (WR) {
        WR.sgnA = WL && vdot(WL.EA, WR.EA) < 0 ? -1 : 1;
        WR.sgnD = WL && vdot(WL.ED, WR.ED) < 0 ? -1 : 1;
    }
    const el = hinges && hinges.leftLowerArm;
    if (hinges && !el) {
        console.warn("[robot_dof] initArmDOF: hinges without a leftLowerArm record: the elbow keeps ARM's constants " +
            '(its clamp [0, 135] from the rest, FA the upper arm\'s turn only): pass the joints file\'s hinges of a VRM exported with it');
    }
    st.elbow = el ? { record: true, XF: vunit(el.axis), FA: vunit(el.forearm_axis || ARM.FA), rest: el.flex_at_rest,
                      flex: [el.deg[0] - el.flex_at_rest, el.deg[1] - el.flex_at_rest] }
                  : { record: false, XF: ARM.XF, FA: ARM.FA, rest: 0, flex: ARM.flex };
    _arms.set(vrm, st);
    return st;
}

function initWrist(vrm, side) {
    const THREE = globalThis.THREE;
    const roll = vrm.scene.getObjectByName(side + 'WristRoll') || null, flex = vrm.scene.getObjectByName(side + 'WristFlex') || null;
    if (!roll || !flex || flex.parent !== roll || !roll.parent) return null;
    const mgr = vrm.nodeConstraintManager;
    let removed = 0;
    if (mgr) {
        for (const c of [...mgr.constraints]) {
            if (c.destination !== roll && c.destination !== flex) continue;
            if (mgr.deleteConstraint) mgr.deleteConstraint(c); else mgr.constraints.delete(c);
            removed++;
        }
    }
    const S = vrm.scene.getWorldQuaternion(new THREE.Quaternion()).invert();
    const inVrm = (o) => S.clone().multiply(o.getWorldQuaternion(new THREE.Quaternion()));
    const m = side === 'left' ? 1 : -1, mir = (u) => (m > 0 ? [u.x, u.y, u.z] : [u.x, -u.y, -u.z]);
    const Pr = inVrm(roll.parent), Pd = inVrm(roll), Wd = inVrm(flex);
    const EL = vunit(mir(new THREE.Vector3(0, 1, 0).applyQuaternion(Pd)));
    const ea = mir(new THREE.Vector3(1, 0, 0).applyQuaternion(Wd)), k = vdot(ea, EL);
    const EA = vunit([ea[0] - k * EL[0], ea[1] - k * EL[1], ea[2] - k * EL[2]]);
    const ED = vcross(EL, EA);
    const B = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(
        new THREE.Vector3(...EL), new THREE.Vector3(...EA), new THREE.Vector3(...ED)));
    const hand = vrm.humanoid?.getRawBoneNode?.(side + 'Hand');
    const hd = hand ? Wd.clone().invert().multiply(inVrm(hand)) : null;
    const restDeg = hd ? 2 * Math.atan2(Math.hypot(hd.x, hd.y, hd.z), Math.abs(hd.w)) / D : null;
    return { roll, flex, removed, EL, EA, ED, B, Bi: B.clone().invert(), squareDeg: Math.asin(Math.min(1, Math.abs(k))) / D, restDeg,
             Lr: roll.quaternion.clone(), Pr, PrI: Pr.clone().invert(), Ld: flex.quaternion.clone(), Pd, PdI: Pd.clone().invert(),
             a: 0, b: 0, c: 0, asked: [0, 0, 0] };
}

function wristDevRange(bDeg) {
    const R = ARM.wristCoupled, box = ARM.wristDev;
    if (!R || !R.length || bDeg < R[0].flexion || bDeg > R[R.length - 1].flexion) return box;
    let i = 1;
    while (i < R.length - 1 && bDeg > R[i].flexion) i++;
    const r0 = R[i - 1], r1 = R[i], t = (bDeg - r0.flexion) / ((r1.flexion - r0.flexion) || 1);
    return [Math.max(box[0], r0.dev_min + t * (r1.dev_min - r0.dev_min)),
            Math.min(box[1], r0.dev_max + t * (r1.dev_max - r0.dev_max))];
}

// (VERIFY3 part B1b: THE NATURAL BRANCH, AND A TURN LIMIT AT ITS CUTS. B1's continuity kept the branch nearer the last
//  output, and in every continuous run of the set that was the natural branch (scan_N: 0 frames apart in 827 runs), while
//  its memo held the far one after a fresh start mid-vault and let go only by a flip. So the natural branch is taken every
//  frame: a fresh start or a cut lands where a continuous run is, and a reachable ask is solved exactly. It is continuous
//  but at three cuts, where alone it turns the hand up to 180 deg in a frame. So each hand keeps a memo (W.memo, in
//  initArmDOF's per-VRM record): the last input and output in the stages' basis and the output's angles. A new input turns
//  the hand at most its own turn since the last input plus ARM.wristLimit.turn: a step from the last output's angles
//  toward the natural branch's, inside the stops (the box is convex in the stages' angles; the deviation re-clamped in the
//  coupled range at the stepped flexion), the largest within that. Only a cut asks more, and no clip comes within 19.7 deg
//  of one. An input that moved more than ARM.wristLimit.jump takes the natural branch at once (a cut). An input equal to
//  the last OUTPUT (a second call in the same frame) returns the last solution and changes nothing; the last INPUT
//  again is not returned early, so a step under way goes on while a clip holds its pose. That
//  needs the frame loop to feed the clip's pose (keepArmPose, VERIFY3 part B1c): three's mixer does not
//  write a held key, and the pass would otherwise read its own output there, return early and freeze the step)
const qAngle = (p, q) => 2 * Math.acos(Math.min(1, Math.abs(p.dot(q))));
function wristSolve(q, W) {
    const THREE = globalThis.THREE;
    const e = new THREE.Euler(), qb = W.Bi.clone().multiply(q).multiply(W.B);
    const M = W.memo || null, L = ARM.wristLimit;
    if (M && Math.abs(qb.dot(M.out)) > 1 - 1e-12) {
        W.a = M.a; W.b = M.b; W.c = M.c; W.asked = M.asked;
        q.copy(M.out).premultiply(W.B).multiply(W.Bi);
        return M;
    }
    e.setFromQuaternion(qb, 'XYZ');
    const lim = (x, r) => Math.min(r[1] * D, Math.max(r[0] * D, x));
    const a0 = e.x, b0 = e.y, c0 = e.z;
    const sA = W.sgnA ?? 1, sD = W.sgnD ?? 1;
    const a = lim(a0, ARM.wristRoll), b = lim(b0, ARM.wristFlex), dl = wristDevRange(sA * b / D);
    const c = lim(c0, sD > 0 ? dl : [-dl[1], -dl[0]]);
    let s = { a, b, c, asked: [a0, b0, c0] };
    const qo = new THREE.Quaternion().setFromEuler(e.set(a, b, c, 'XYZ'));
    if (M && L && qAngle(qb, M.in) <= L.jump * D) {
        const allow = qAngle(qb, M.in) + L.turn * D;
        if (qAngle(qo, M.out) > allow) {
            const at = (u) => {
                const bu = M.b + u * (b - M.b), du = wristDevRange(sA * bu / D);
                return [M.a + u * (a - M.a), bu, lim(M.c + u * (c - M.c), sD > 0 ? du : [-du[1], -du[0]])];
            };
            let lo = 0, hi = 1;
            for (let i = 0; i < 30; i++) {
                const m = (lo + hi) / 2, v = at(m);
                if (qAngle(qo.setFromEuler(e.set(v[0], v[1], v[2], 'XYZ')), M.out) <= allow) lo = m; else hi = m;
            }
            const v = at(lo);
            s = { a: v[0], b: v[1], c: v[2], asked: [a0, b0, c0], limited: true };
            qo.setFromEuler(e.set(v[0], v[1], v[2], 'XYZ'));
        }
    }
    W.a = s.a; W.b = s.b; W.c = s.c; W.asked = s.asked;
    W.memo = { in: qb.clone(), out: qo.clone(), a: s.a, b: s.b, c: s.c, asked: s.asked };
    q.copy(qo).premultiply(W.B).multiply(W.Bi);
    return s;
}

// THE CLIP'S POSE FOR THE ARM PASS, EVERY FRAME (VERIFY3 part B1c, 11-05; the lead's call, FIX2/BRIEF_b2.md call 2). three's
// mixer writes a bone only when its mixed value changed since its last write (PropertyMixer.apply), and the passes write
// their solve into the same normalized bones, so on a held key the arm pass read its own output as the clip's ask: a wrist
// step under way froze, a held hand took its forearm's twist again every frame (climbLedge's left: 87 deg over the clip)
// and a held forearm lost its twist (ask_me's right at 24 fps: a 93 deg pop). keepArmPose(vrm), right after
// mixer.update, keeps the clip's pose of the bones the arm pass reads (the clavicles, which rehomeBody folds into the upper
// arms, the upper arms, the forearms, the hands); the frame loop has the mixer write every bound value first
// (body-runtime-core.js), so what it keeps is the clip's, not the pass's:
//   mixer.update(dt); writeAll(mixer); keepArmPose(vrm); rehomeBody(...); ...; applyArmDOF(...); ...
const ARM_POSE_BONES = ['Shoulder', 'UpperArm', 'LowerArm', 'Hand'].flatMap((b) => ['left' + b, 'right' + b]);
const _armPose = new WeakMap();
export function keepArmPose(vrm) {
    let k = _armPose.get(vrm);
    if (!k) {
        const nodes = ARM_POSE_BONES.map((n) => vrm.humanoid.getNormalizedBoneNode(n)).filter(Boolean);
        _armPose.set(vrm, (k = { nodes, qs: nodes.map((o) => o.quaternion.clone()) }));
    }
    k.nodes.forEach((o, i) => k.qs[i].copy(o.quaternion));
}

export function applyArmDOF(vrm, stats, dt, clearance = 8) {
    const THREE = globalThis.THREE;
    if (clearance) applyArmClearance(vrm, clearance);
    const H = vrm.humanoid, A = ARM;
    let st = _arms.get(vrm);
    if (!st) {
        console.warn('[robot_dof] applyArmDOF: initArmDOF(vrm, hinges) was not called at load: initialized now, without the ' +
            'hinges (the elbow on ARM\'s constants) and from the pose the VRM has now');
        st = initArmDOF(vrm);
    }
    const elbow = st.elbow;
    const q = new THREE.Quaternion(), r = new THREE.Quaternion(), tw = new THREE.Quaternion(), qa = new THREE.Quaternion();
    const qs = new THREE.Quaternion();
    const v = new THREE.Vector3(), ax = (a) => v.set(a[0], a[1], a[2]);
    const mirror = (src, m, out) => (m > 0 ? out.copy(src) : out.set(src.x, -src.y, -src.z, src.w));
    const angleAbout = (qq, a) => {
        twistAbout(qq, a, tw);
        return wrapPi(2 * Math.atan2(tw.x * a[0] + tw.y * a[1] + tw.z * a[2], tw.w));
    };
    const clampD = (x, lo, hi) => Math.min(hi, Math.max(lo, x / D)) * D;
    const note = (k, before, after) => {
        if (stats) stats[k] = Math.max(stats[k] || 0, 2 * Math.acos(Math.min(1, Math.abs(before.dot(after)))) / D);
    };
    const rollFor = (phi, d) => {
        const d0 = rotX(d, -phi), k = vdot(d0, A.RY);
        const p = vunit([d0[0] - k * A.RY[0], d0[1] - k * A.RY[1], d0[2] - k * A.RY[2]]);
        return Math.atan2(vdot(vcross(A.U, p), A.nRY), vdot(A.U, p));
    };
    for (const side of ['left', 'right']) {
        const m = side === 'left' ? 1 : -1, s = st[side], W = s.wrist || null;
        const ua = H.getNormalizedBoneNode(side + 'UpperArm'), la = H.getNormalizedBoneNode(side + 'LowerArm');
        const hand = H.getNormalizedBoneNode(side + 'Hand');
        if (!ua || !la) continue;
        const FAx = W ? W.EL : elbow.FA;
        mirror(la.quaternion, m, q);
        const before = q.clone();
        const flex = clampD(angleAbout(q, elbow.XF), elbow.flex[0], elbow.flex[1]);
        qa.setFromAxisAngle(ax(elbow.XF), flex);
        const pron = angleAbout(qa.clone().invert().multiply(q), FAx);
        mirror(qa, m, la.quaternion);
        note(side + 'LowerArm', before, qa);
        if (hand) {
            mirror(hand.quaternion, m, q);
            const hb = q.clone();
            q.premultiply(r.setFromAxisAngle(ax(FAx), pron));
            if (W) {
                wristSolve(q, W);
            } else {
                const roll = angleAbout(q, elbow.FA);
                q.multiply(r.setFromAxisAngle(ax(elbow.FA), -roll)).multiply(r.setFromAxisAngle(ax(elbow.FA), clampD(roll, A.wristRoll[0], A.wristRoll[1])));
            }
            mirror(q, m, hand.quaternion);
            note(side + 'Hand', hb, q);
            if (W) {
                mirror(r.setFromAxisAngle(ax(W.EL), W.a), m, qs);
                W.roll.quaternion.copy(W.PrI).multiply(qs).multiply(W.Pr).multiply(W.Lr);
                mirror(r.setFromAxisAngle(ax(W.EA), W.b), m, qs);
                W.flex.quaternion.copy(W.PdI).multiply(qs).multiply(W.Pd).multiply(W.Ld);
            }
        }
        mirror(ua.quaternion, m, q);
        const qb = q.clone();
        const dv = new THREE.Vector3(1, 0, 0).applyQuaternion(q), d = [dv.x, dv.y, dv.z];
        const fd = flex / D + elbow.rest;
        const rMin = (A.hang.rollMin + (A.roll[0] - A.hang.rollMin) * smooth(A.hang.flex[0], A.hang.flex[1], fd)) * D;
        const rMax = A.roll[1] * D, pLo = A.pitch[0] * D, pHi = A.pitch[1] * D;
        const base = Math.atan2(d[2], d[1]) - Math.atan2(A.RY[2], A.RY[1]);
        let best = null;
        for (const c of [wrapPi(base + Math.PI / 2), wrapPi(base - Math.PI / 2)]) {
            const p = Math.min(pHi, Math.max(pLo, c)), rr = rollFor(p, d);
            const cost = Math.abs(p - c) + Math.max(0, rMin - rr, rr - rMax) + 1e-3 * Math.abs(wrapPi(p - s.phi));
            if (!best || cost < best.cost) best = { p, cost };
        }
        const target = Math.abs(d[0]) > Math.cos(10 * D) ? s.phi : best.p, step = A.pitchRate * D * (dt || 1 / 30);
        const phi = Math.min(pHi, Math.max(pLo, s.phi + Math.min(step, Math.max(-step, wrapPi(target - s.phi)))));
        s.phi = phi;
        const rho = Math.min(rMax, Math.max(rMin, rollFor(phi, d)));
        const swing = new THREE.Quaternion().setFromAxisAngle(ax([1, 0, 0]), phi)
            .multiply(r.setFromAxisAngle(ax(A.nRY), rho - A.rollT));
        const clear = Math.max(smooth(A.hang.flex[0], A.hang.flex[1], fd), smooth(A.hang.roll[0], A.hang.roll[1], rho / D));
        const tMin = A.hang.twistMin + (A.twist[0] - A.hang.twistMin) * clear;
        const tau = clampD(angleAbout(swing.clone().invert().multiply(q), [1, 0, 0]), tMin, A.twist[1]);
        q.copy(swing).multiply(r.setFromAxisAngle(ax([1, 0, 0]), tau));
        mirror(q, m, ua.quaternion);
        note(side + 'UpperArm', qb, q);
        if (s.helper) s.helper.quaternion.copy(s.Pinv).multiply(r.setFromAxisAngle(ax([1, 0, 0]), phi)).multiply(s.P).multiply(s.Lrest);
    }
}

const FINGER_PINS = ['Index', 'Middle', 'Ring', 'Little'].flatMap((f) => ['Proximal', 'Intermediate', 'Distal'].map((s) => f + s))
    .concat(['ThumbProximal', 'ThumbDistal']);
const _hands = new WeakMap();

export function setupHandDOF(vrm, hinges) {
    const THREE = globalThis.THREE;
    vrm.scene.updateMatrixWorld(true);
    const H = vrm.humanoid, mgr = vrm.nodeConstraintManager, st = { hinges, side: {} };
    const meta = hinges.leftThumbMetacarpal, rot = hinges.leftThumbRotor;
    for (const side of ['left', 'right']) {
        const m = side === 'left' ? 1 : -1;
        const helper = vrm.scene.getObjectByName(side + 'ThumbRotor') || null;
        let removed = 0;
        if (helper && mgr) {
            for (const c of [...mgr.constraints]) {
                if (c.destination !== helper) continue;
                if (mgr.deleteConstraint) mgr.deleteConstraint(c); else mgr.constraints.delete(c);
                removed++;
            }
        }
        const mc = H.getNormalizedBoneNode(side + 'ThumbMetacarpal'), px = H.getNormalizedBoneNode(side + 'ThumbProximal');
        let m0 = rot ? rot.axis : [1, 0, 0];
        if (mc && px) {
            const a = mc.getWorldPosition(new THREE.Vector3()), b = px.getWorldPosition(new THREE.Vector3());
            m0 = vunit([m * (b.x - a.x), b.y - a.y, b.z - a.z]);
        }
        const di = H.getNormalizedBoneNode(side + 'ThumbDistal');
        let s0 = m0;
        if (px && di) {
            const b = px.getWorldPosition(new THREE.Vector3()), c = di.getWorldPosition(new THREE.Vector3());
            s0 = vunit([m * (c.x - b.x), c.y - b.y, c.z - b.z]);
        }
        const P = helper ? helper.parent.getWorldQuaternion(new THREE.Quaternion()) : null;
        st.side[side] = { helper, removed, m0, s0, alpha: 0, beta: 0, Lrest: helper ? helper.quaternion.clone() : null, P,
                          Pinv: P ? P.clone().invert() : null };
    }
    st.ok = !!(meta && rot);
    _hands.set(vrm, st);
    return st;
}

function handDebug(vrm) {
    const st = _hands.get(vrm);
    return st ? { left: st.side.left.dbg, right: st.side.right.dbg } : null;
}

export function applyHandDOF(vrm, stats) {
    const THREE = globalThis.THREE;
    const st = _hands.get(vrm);
    if (!st) return;
    const H = vrm.humanoid, T = st.hinges;
    const q = new THREE.Quaternion(), r = new THREE.Quaternion(), tw = new THREE.Quaternion(), v = new THREE.Vector3();
    const ax = (a) => v.set(a[0], a[1], a[2]);
    const mirror = (src, m, out) => (m > 0 ? out.copy(src) : out.set(src.x, -src.y, -src.z, src.w));
    const angleAbout = (qq, a) => {
        twistAbout(qq, a, tw);
        return wrapPi(2 * Math.atan2(tw.x * a[0] + tw.y * a[1] + tw.z * a[2], tw.w));
    };
    const range = (j) => [(j.deg[0] - j.flex_at_rest) * D, (j.deg[1] - j.flex_at_rest) * D];
    const clampR = (x, rr) => Math.min(rr[1], Math.max(rr[0], x));
    const note = (k, before, after) => {
        if (stats) stats[k] = Math.max(stats[k] || 0, 2 * Math.acos(Math.min(1, Math.abs(before.dot(after)))) / D);
    };
    for (const side of ['left', 'right']) {
        const m = side === 'left' ? 1 : -1, s = st.side[side];
        const turned = {};
        for (const b of FINGER_PINS) {
            if (st.ok && b.startsWith('Thumb')) continue;
            const j = T['left' + b], node = H.getNormalizedBoneNode(side + b);
            if (!j || !node) continue;
            mirror(node.quaternion, m, q);
            const before = q.clone();
            turned[b] = { j, node, before, g: clampR(angleAbout(q, j.axis), range(j)) };
            q.setFromAxisAngle(ax(j.axis), turned[b].g);
            mirror(q, m, node.quaternion);
            note(side + b, before, q);
        }
        const lp = turned.LittleProximal, li = turned.LittleIntermediate;
        if (lp && li) {
            const over = (lp.g / D + lp.j.flex_at_rest) + (li.g / D + li.j.flex_at_rest) - 93;
            if (over > 0) {
                const room = (t) => Math.max(0, t.g - range(t.j)[0]), tot = over * D;
                let d1 = Math.min(0.5 * tot, room(lp));
                const d2 = Math.min(tot - d1, room(li));
                d1 = Math.min(tot - d2, room(lp));
                lp.g -= d1; li.g -= d2;
                for (const t of [lp, li]) {
                    q.setFromAxisAngle(ax(t.j.axis), t.g);
                    mirror(q, m, t.node.quaternion);
                    note(side + (t === lp ? 'LittleProximal' : 'LittleIntermediate'), t.before, q);
                }
            }
        }
        const mc = H.getNormalizedBoneNode(side + 'ThumbMetacarpal');
        if (!st.ok || !mc) continue;
        const Yr = vunit(T.leftThumbRotor.axis), m0 = s.m0;
        const P0 = vunit(vcross(vcross(Yr, T.leftThumbMetacarpal.axis), Yr));
        mirror(mc.quaternion, m, q);
        const before = q.clone(), qmClip = q.clone();
        const dv = new THREE.Vector3(m0[0], m0[1], m0[2]).applyQuaternion(q), d = [dv.x, dv.y, dv.z];
        const A = vdot(Yr, m0), Bs = vdot(Yr, vcross(P0, m0)), Rn = Math.hypot(A, Bs), ph = Math.atan2(Bs, A);
        const bR = range(T.leftThumbMetacarpal), aR = range(T.leftThumbRotor);
        const c = Math.acos(Math.max(-1, Math.min(1, vdot(Yr, d) / Math.max(Rn, 1e-9))));
        let beta = null;
        for (const cand of [wrapPi(ph + c), wrapPi(ph - c)]) {
            const b = clampR(cand, bR), cost = Math.abs(b - cand) + 1e-3 * Math.abs(b - s.beta);
            if (beta === null || cost < beta.cost) beta = { b, cost };
        }
        beta = beta.b;
        const mb = vrot(m0, P0, beta);
        const off = (w) => { const k = vdot(w, Yr); return [w[0] - k * Yr[0], w[1] - k * Yr[1], w[2] - k * Yr[2]]; };
        const p1 = off(mb), p2 = off(d), n1 = Math.hypot(...p1), n2 = Math.hypot(...p2);
        const aDir = n1 > 1e-6 && n2 > 1e-6 ? Math.atan2(vdot(vcross(p1, p2), Yr), vdot(p1, p2)) : 0;
        const aTw = angleAbout(q, Yr);
        const w = smooth(4 * D, 12 * D, Math.asin(Math.min(1, Math.min(n1, n2))));
        let alpha = clampR(aTw + w * wrapPi(aDir - aTw), aR);
        const dirOf = (a, b) => vrot(vrot(m0, P0, b), Yr, a);
        const miss = (a, b) => 1 - vdot(dirOf(a, b), d);
        const bMax = (a) => {
            const o = a / D + T.leftThumbRotor.flex_at_rest;
            const lim = o <= 40 ? 87 : o <= 50 ? 87 - 0.1 * (o - 40) : 86 - 0.7 * (o - 50);
            return Math.min(bR[1], (lim - T.leftThumbMetacarpal.flex_at_rest) * D);
        };
        if (miss(alpha, beta) > 1e-6 || beta > bMax(alpha)) {
            const cost = (a, b) => miss(a, b) + (1 - w) * 0.05 * (a - aTw) ** 2
                + 0.002 * (Math.abs(a - s.alpha) + Math.abs(b - s.beta));
            const b0 = Math.min(beta, bMax(alpha));
            let best = { a: alpha, b: b0, e: cost(alpha, b0) };
            for (let a = aR[0]; a <= aR[1] + 1e-9; a += 5 * D) {
                for (let b = bR[0]; b <= bMax(a) + 1e-9; b += 5 * D) {
                    const e = cost(a, b);
                    if (e < best.e) best = { a, b, e };
                }
            }
            for (let step = 2.5 * D; step > 0.02 * D; step /= 2) {
                for (let moved = true; moved;) {
                    moved = false;
                    for (const [da, db] of [[step, 0], [-step, 0], [0, step], [0, -step]]) {
                        const a = clampR(best.a + da, aR), b = clampR(best.b + db, [bR[0], bMax(a)]), e = cost(a, b);
                        if (e < best.e - 1e-12) { best = { a, b, e }; moved = true; }
                    }
                }
            }
            alpha = best.a; beta = best.b;
        }
        s.alpha = alpha; s.beta = beta;
        s.dbg = { alpha: alpha / D, beta: beta / D, aDir: aDir / D, aTw: aTw / D, w, d };
        const qr = new THREE.Quaternion().setFromAxisAngle(ax(Yr), alpha);
        q.copy(qr).multiply(r.setFromAxisAngle(ax(P0), beta));
        mirror(q, m, mc.quaternion);
        note(side + 'ThumbMetacarpal', before, q);
        const ourChain = q.clone(), clipChain = qmClip;
        for (const b of ['ThumbProximal', 'ThumbDistal']) {
            const j = T['left' + b], node = H.getNormalizedBoneNode(side + b);
            if (!j || !node) continue;
            mirror(node.quaternion, m, q);
            const before2 = q.clone();
            clipChain.multiply(q);
            const u = new THREE.Vector3(s.s0[0], s.s0[1], s.s0[2]).applyQuaternion(clipChain)
                .applyQuaternion(ourChain.clone().invert());
            const a = vunit(j.axis), off = (w) => { const k = vdot(w, a); return [w[0] - k * a[0], w[1] - k * a[1], w[2] - k * a[2]]; };
            const p1 = off(s.s0), p2 = off([u.x, u.y, u.z]);
            const g = Math.hypot(...p1) > 1e-6 && Math.hypot(...p2) > 1e-6
                ? Math.atan2(vdot(vcross(p1, p2), a), vdot(p1, p2)) : angleAbout(q, j.axis);
            q.setFromAxisAngle(ax(a), clampR(g, range(j)));
            ourChain.multiply(q);
            mirror(q, m, node.quaternion);
            note(side + b, before2, q);
        }
        if (s.helper) {
            mirror(qr, m, r);
            s.helper.quaternion.copy(s.Pinv).multiply(r).multiply(s.P).multiply(s.Lrest);
        }
    }
}

// THE CROWN (10-19: the petals take part in the face's expressions). VRM expressions bind morph targets
// and materials, never bones, so the crown reads the face's expression weights each frame and blends each petal's fold
// phi from its states (refstudy/SPEC.md 3.3: phi 0 = radial in the face plane, + folding back; the petal bones rest at
// 35 with local X on the hinge, + folding back), adds the listening bias toward where the eyes look (the petals facing
// it open flatter), holds every petal on its BUILT stops (PETAL_FOLD), keeps SPEC's stem interlock (a stem at 70 or more
// while the head rolls 4 deg or more toward it), and moves no petal faster than its lead-screw actuator would (240 deg/s).
//   setupCrown(vrm) once at load; applyCrown(vrm, dt[, { state, weight }]) each frame after the face's expressions are
//   set and before vrm.update (state: one of CROWN_STATES blended on top, e.g. 'thinking', 'resting', 'curious')
// THE STATIONS' CLOCK ANGLES (fix round 1, 10-29), deg from 12 o'clock, + toward the robot's left: v2_crown.CLOCKS, as
// built, petal_00 .. petal_11 in its _stations() order (the left side top to bottom, then the right bottom to top;
// test_crown_dof.mjs checks them against v2_crown.py). The look's bias weighs each petal by its own station (the even
// steps of 19 .. 140 used before lay up to 15.8 deg off them). A petal's rank (the top pair 0, down each side to the
// stems 5) is its index's: i on the left, 11 - i on the right
const PETAL_A = [18.4, 49.4, 79.8, 107.4, 128.2, 148.5, -148.5, -128.2, -107.4, -79.8, -49.4, -18.4];
const PETAL_REST = 35;
const PETAL_FOLD = [[-6, 100], [-6, 100], [-6, 100], [-6, 100], [10, 100], [30, 100],
                           [30, 100], [10, 100], [-6, 100], [-6, 100], [-6, 100], [-6, 100]];
const STEM_LOCK = { roll: 4, fold: 70 };
const CROWN_STATES = {
    neutral: [35, 35, 35, 35, 35, 35],
    happy: [2, 8, 16, 26, 36, 44],
    angry: [-6, 20, 60, 74, 82, 88],
    sad: [70, 76, 82, 88, 92, 94],
    relaxed: [55, 58, 60, 62, 64, 66],
    surprised: [-4, -4, -2, 0, 10, 30],
    thinking: [0, 0, 0, 0, 10, 30],
    listening: [28, 28, 28, 28, 28, 30],
    curious: [-6, 30, 30, 30, 58, 58],
    resting: [97, 97, 97, 97, 97, 97],
};
const CROWN_EMOTIONS = ['happy', 'angry', 'sad', 'relaxed', 'surprised'];
const _crowns = new WeakMap();

const HEAD_STATES = {
    happy: { pitch: -6, roll: 5, pan: 0 },
    angry: { pitch: 8, roll: 0, pan: 0 },
    sad: { pitch: 12, roll: -3, pan: 0 },
    relaxed: { pitch: 3, roll: 3, pan: 0 },
    surprised: { pitch: -8, roll: 0, pan: 0 },
    curious: { pitch: -2, roll: 9, pan: 0 },
    thinking: { pitch: -6, roll: 4, pan: 10 },
};
const _heads = new WeakMap();

export function applyHeadExpression(vrm, dt, opts = {}) {
    const THREE = globalThis.THREE;
    const H = vrm.humanoid, head = H?.getNormalizedBoneNode('head'), neck = H?.getNormalizedBoneNode('neck');
    if (!head) return;
    const em = vrm.expressionManager, val = (n) => (em ? em.getValue(n) || 0 : 0);
    const ws = CROWN_EMOTIONS.map(val), sum = ws.reduce((a, b) => a + b, 0), k = sum > 1 ? 1 / sum : 1;
    const want = { pitch: 0, roll: 0, pan: 0 };
    CROWN_EMOTIONS.forEach((e, j) => { for (const c in want) want[c] += k * ws[j] * HEAD_STATES[e][c]; });
    if (opts.state && HEAD_STATES[opts.state]) {
        for (const c in want) want[c] += (opts.weight ?? 1) * (HEAD_STATES[opts.state][c] - want[c]);
    }
    let st = _heads.get(vrm);
    if (!st) _heads.set(vrm, (st = { pitch: 0, roll: 0, pan: 0 }));
    const step = 120 * dt;
    for (const c in want) st[c] += Math.max(-step, Math.min(step, want[c] - st[c]));
    const q = new THREE.Quaternion(), r = new THREE.Quaternion();
    q.setFromAxisAngle(new THREE.Vector3(1, 0, 0), st.pitch * D).multiply(r.setFromAxisAngle(new THREE.Vector3(0, 0, 1), -st.roll * D));
    head.quaternion.premultiply(q);
    if (neck && st.pan) neck.quaternion.premultiply(q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), st.pan * D));
    const nq = neck ? neck.quaternion : new THREE.Quaternion();
    const e = new THREE.Euler().setFromQuaternion(nq.clone().multiply(head.quaternion), 'YXZ');
    const cl = (x, rr) => Math.min(rr[1] * D, Math.max(rr[0] * D, x));
    const pan = cl(e.y, HEAD_RANGE.pan), nod = cl(e.x, HEAD_RANGE.x), rl = cl(e.z, HEAD_RANGE.z);
    if (pan !== e.y || nod !== e.x || rl !== e.z) {
        if (neck) neck.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), pan);
        head.quaternion.setFromEuler(new THREE.Euler(nod, neck ? 0 : pan, rl, 'YXZ'));
    }
}

export function setupCrown(vrm) {
    const petals = [];
    for (let i = 0; i < 12; i++) {
        const o = vrm.scene.getObjectByName('petal_' + String(i).padStart(2, '0'));
        petals.push(o ? { o, rest: o.quaternion.clone(), phi: PETAL_REST } : null);
    }
    const st = { petals, found: petals.filter(Boolean).length };
    _crowns.set(vrm, st);
    return st;
}

export function applyCrown(vrm, dt, opts = {}) {
    const THREE = globalThis.THREE;
    const st = _crowns.get(vrm);
    if (!st) return;
    const em = vrm.expressionManager, val = (n) => (em ? em.getValue(n) || 0 : 0);
    const ws = CROWN_EMOTIONS.map(val), sum = ws.reduce((a, b) => a + b, 0), k = sum > 1 ? 1 / sum : 1;
    const look = val('lookLeft') - val('lookRight');
    const head = vrm.humanoid?.getNormalizedBoneNode('head');
    const roll = head ? -2 * Math.atan2(head.quaternion.z, head.quaternion.w) / D : 0;
    const X = new THREE.Vector3(1, 0, 0), q = new THREE.Quaternion();
    for (let i = 0; i < 12; i++) {
        const p = st.petals[i];
        if (!p) continue;
        const r = i < 6 ? i : 11 - i;
        let phi = CROWN_STATES.neutral[r];
        CROWN_EMOTIONS.forEach((e, j) => { phi += k * ws[j] * (CROWN_STATES[e][r] - CROWN_STATES.neutral[r]); });
        if (opts.state && CROWN_STATES[opts.state]) phi += (opts.weight ?? 1) * (CROWN_STATES[opts.state][r] - phi);
        phi -= 15 * Math.abs(look) * Math.max(0, Math.cos((PETAL_A[i] - Math.sign(look) * 90) * D));
        const [lo0, hi] = PETAL_FOLD[i];
        const toward = PETAL_A[i] > 0 ? roll : -roll;
        const lo = r === 5 && toward >= STEM_LOCK.roll - 1e-6 ? Math.max(lo0, STEM_LOCK.fold) : lo0;
        phi = Math.min(hi, Math.max(lo, phi));
        const step = 240 * dt;
        p.phi += Math.max(-step, Math.min(step, phi - p.phi));
        p.phi = Math.min(hi, Math.max(lo0, p.phi));
        p.o.quaternion.copy(p.rest).multiply(q.setFromAxisAngle(X, (p.phi - PETAL_REST) * D));
    }
}
