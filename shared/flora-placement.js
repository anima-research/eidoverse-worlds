const _placedPlants = [];
export function resetFloraOccupancy() { _placedPlants.length = 0; }
function occupancyConflict(x, z, r) {
    for (let i = 0; i < _placedPlants.length; i++) {
        const p = _placedPlants[i];
        const rr = (r + p.r) * 0.75;
        const dx = x - p.x, dz = z - p.z;
        if (dx * dx + dz * dz < rr * rr) return true;
    }
    return false;
}

export function valueNoise2D(seed) {
    const h = (x, y) => { const s = Math.sin(x * 12.9898 + y * 78.233 + seed * 37.719) * 43758.5453; return s - Math.floor(s); };
    return (x, y) => {
        const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
        const ux = xf * xf * (3 - 2 * xf), uy = yf * yf * (3 - 2 * yf);
        return (h(xi, yi) * (1 - ux) + h(xi + 1, yi) * ux) * (1 - uy)
            + (h(xi, yi + 1) * (1 - ux) + h(xi + 1, yi + 1) * ux) * uy;
    };
}

export function placeInstances(o, spec) { const it = placing(o, spec); for (;;) { const r = it.next(); if (r.done) return r.value; } }
/** placeInstances a row of plants at a time (it yields after each), for a page that has frames to draw meanwhile. */
export function* placing(o, spec) {
    const rng = (() => { let s = (o.seed ?? 7) * 2654435761 % 2147483647;
        return () => { s = (s * 16807) % 2147483647; return s / 2147483647; }; })();
    const noise = valueNoise2D(o.seed ?? 7);
    const W = o.width, D = o.depth, cx = o.center[0], cz = o.center[1];
    const step = 1 / Math.sqrt(spec.density * (o.density ?? 1) * (o.footprint === 'organic' ? 1.45 : 1));
    const out = [];
    const organic = o.footprint === 'organic';
    const sstep = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
    const EXT = 1.25;
    for (let gx = -W * EXT / 2; gx < W * EXT / 2; gx += step, yield) for (let gz = -D * EXT / 2; gz < D * EXT / 2; gz += step) {
        const x = cx + gx + (rng() - 0.5) * step, z = cz + gz + (rng() - 0.5) * step;
        if (o.clipFn && o.clipFn(x, z)) continue;
        const r = Math.sqrt(((x - cx) / (W / 2)) ** 2 + ((z - cz) / (D / 2)) ** 2);
        if (r > EXT) continue;
        if (r > 1) {
            if (rng() > 0.055 * (1 - (r - 1) / (EXT - 1))) continue;
        } else if (rng() < sstep(0.82, 1.04, r)) continue;
        if (organic) {
            const f = 3.4 / Math.max(W, D);
            const m = noise(x * f + 31.7, z * f + 17.3);
            if (m < 0.4 + 0.28 * Math.min(1, r)) continue;
        }
        const dN = noise(x * 0.05, z * 0.05);
        if (dN < 0.5 - spec.clump && rng() < 0.85) continue;
        const p = finishPlacement(x, z, o, spec, rng, step, true);
        if (p) { if (o.placementSink) o.placementSink(p); else out.push(p); }
    }
    return out;
}

function finishPlacement(x, z, o, spec, rng, step, selfCheck) {
    let y, ntx = 0, ntz = 0;
    if (o._surfaceAt) {
        const hit = o._surfaceAt(x, z);
        if (!hit) return null;
        if (o.maxSlope && hit.slope > o.maxSlope) return null;
        y = hit.y;
        const k = o._align;
        if (k > 0) {
            ntx = Math.atan2(hit.nz, hit.ny) * k;
            ntz = -Math.atan2(hit.nx, hit.ny) * k;
        }
    } else {
        y = o.heightFn ? o.heightFn(x, z) : (o.y ?? 0);
        if (o.heightFn && o.maxSlope) {
            const eps = step * 0.5;
            const sx = (o.heightFn(x + eps, z) - y) / eps, sz = (o.heightFn(x, z + eps) - y) / eps;
            if (Math.atan(Math.hypot(sx, sz)) > o.maxSlope) return null;
        }
    }
    const [s0, s1] = spec.baseScale;
    const scale = s0 + rng() * (s1 - s0);
    if (spec.footRadius && o.avoid !== false) {
        const r = spec.footRadius * scale;
        if (selfCheck && occupancyConflict(x, z, r)) return null;
        _placedPlants.push({ x, z, r });
    }
    const leanAz = rng() * Math.PI * 2, lean = (rng() - 0.5) * 0.16;
    const spin = rng();
    const yaw = o.heading != null
        ? o.heading + (spin - 0.5) * 2 * (o.headingJitter ?? 0.15)
        : spin * Math.PI * 2;
    return {
        x, y, z, yaw,
        scale, tilt: 0,
        tx: ntx + Math.cos(leanAz) * lean, tz: ntz + Math.sin(leanAz) * lean,
        colorVar: rng(), phase: rng() * Math.PI * 2,
    };
}

/** Authored placements ([x, z, scale?] each): the exact spots, with seeded yaw/colour/phase so they reproduce
 *  per seed, and their footprints registered for occupancy — the same answer in the browser and the native
 *  projection. y: o._surfaceAt (a building's floor) when given, else o.heightFn, else o.y. */
export function placeExplicit(o, spec) {
    return o.placements.map((pl, pi) => {
        const pr = (() => { let sN = ((o.seed ?? 7) * 131 + pi * 37 + 5) % 2147483647;
            return () => { sN = (sN * 16807) % 2147483647; return sN / 2147483647; }; })();
        const scale = pl[2] ?? 1;
        if (spec.footRadius) _placedPlants.push({ x: pl[0], z: pl[1], r: spec.footRadius * scale });
        const sy = o._surfaceAt ? (o._surfaceAt(pl[0], pl[1])?.y ?? 0) : null;
        return {
            x: pl[0], y: sy ?? (o.heightFn ? o.heightFn(pl[0], pl[1]) : (o.y ?? 0)), z: pl[1],
            yaw: pr() * Math.PI * 2,
            scale, tilt: 0, colorVar: pr(),
            phase: pr() * Math.PI * 2,
        };
    });
}

export function placeRows(o, spec) {
    const rng = (() => { let s = ((o.seed ?? 7) + 5) * 2654435761 % 2147483647;
        return () => { s = (s * 16807) % 2147483647; return s / 2147483647; }; })();
    const r = typeof o.rows === 'object' ? o.rows : {};
    const k = o.density ?? 1;
    const gap = r.spacing ?? 0.76, inRow = (r.plant ?? 0.24) / Math.max(1, k);
    const ang = r.angle ?? 0, jit = r.jitter ?? 0.05;
    const skip = Math.min(0.95, (r.skip ?? 0.03) + Math.max(0, 1 - k));
    const stride = Math.max(1, r.stride ?? 1), phase = r.phase ?? 0;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const W = o.width, D = o.depth, cx = o.center[0], cz = o.center[1];
    const out = [];
    let rowI = 0;
    for (let rz = -D / 2 + gap * 0.5; rz <= D / 2 - gap * 0.2; rz += gap, rowI++) {
        if ((rowI + phase) % stride !== 0) continue;
        const end0 = -W / 2 + rng() * inRow * 1.6, end1 = W / 2 - rng() * inRow * 1.6;
        for (let rx = end0 + inRow * 0.5; rx <= end1; rx += inRow) {
            if (rng() < skip) continue;
            const lxx = rx + (rng() - 0.5) * jit * 2, lzz = rz + (rng() - 0.5) * jit * 2;
            const x = cx + lxx * ca - lzz * sa, z = cz + lxx * sa + lzz * ca;
            if (o.clipFn && o.clipFn(x, z)) continue;
            const p = finishPlacement(x, z, o, spec, rng, inRow, false);
            if (p) out.push(p);
        }
    }
    return out;
}

