// shared/unstuck.js against a fake resolver with resolveColliders' contract: a box is a FLOOR to a body within 8 cm of
// its top (or above it, within a step), a WALL (shoved out on x/z) when the body's span overlaps it; terrain is 0.
//   bun test/shared/unstuck-test.ts
import { suite } from "../gate/suite.ts";
import { findFreeSpot, RINGS, REACH } from "../../shared/unstuck.js";
import { MOVER } from "../../shared/mover.js";

const STEP = MOVER.body.step, TALL = 1.9, R = 0.32;
type Box = { x0: number; x1: number; z0: number; z1: number; bottom: number; top: number };
function makeProbe(boxes: Box[], terrain = 0) {
  return (x: number, y: number, z: number) => {
    let ground = terrain, px = x, pz = z;
    for (const b of boxes) {
      const inXZ = px > b.x0 - R && px < b.x1 + R && pz > b.z0 - R && pz < b.z1 + R;
      const strictXZ = px > b.x0 && px < b.x1 && pz > b.z0 && pz < b.z1;
      if (!inXZ) continue;
      if (y >= b.top - 0.08) { if (strictXZ && b.top <= y + STEP && b.top > ground) ground = b.top; continue; }
      if (y + TALL > b.bottom) {
        const d = ([[px - (b.x0 - R), "x", b.x0 - R], [(b.x1 + R) - px, "x", b.x1 + R],
          [pz - (b.z0 - R), "z", b.z0 - R], [(b.z1 + R) - pz, "z", b.z1 + R]] as [number, string, number][]).sort((a, c) => a[0] - c[0])[0];
        if (d[1] === "x") px = d[2]; else pz = d[2];
      }
    }
    return { x: px, z: pz, ground };
  };
}

const { check: ok, done } = suite("unstuck");
const unmoved = (s: any, p: { x: number; z: number }) => s.x === p.x && s.z === p.z;

const roof: Box = { x0: -5, x1: 5, z0: -5, z1: 5, bottom: 4, top: 5 };
let s = findFreeSpot(makeProbe([roof]), { x: 1, y: 4.1, z: 1 });
ok("U1 sunk deeper than a step into a roof → on top of it, where you stood across", s?.how === "on-top" && Math.abs(s.y - 5) < 1e-9 && unmoved(s, { x: 1, z: 1 }), s);

s = findFreeSpot(makeProbe([roof]), { x: 1, y: 5, z: 1 });
ok("U2 standing on the roof → left alone", s?.how === "free" && s.y === 5, s);

s = findFreeSpot(makeProbe([{ x0: -5, x1: 5, z0: -5, z1: 5, bottom: 2.2, top: 2.5 }]), { x: 0, y: 0, z: 0 });
ok("U3 walled in under a roof, but nothing holds you → left alone, not lifted onto the roof", s?.how === "free" && s.y === 0, s);

const storeys: Box[] = [{ x0: -5, x1: 5, z0: -5, z1: 5, bottom: 1, top: 2.8 }, { x0: -5, x1: 5, z0: -5, z1: 5, bottom: 5.4, top: 5.6 }];
s = findFreeSpot(makeProbe(storeys), { x: 0, y: 1.5, z: 0 });
ok("U4 caught inside the lower of two slabs → onto the NEAREST top (2.8), not the one above it", s?.how === "on-top" && Math.abs(s.y - 2.8) < 1e-9, s);

const pillar: Box = { x0: -1, x1: 1, z0: -1, z1: 1, bottom: 0, top: 30 };
s = findFreeSpot(makeProbe([pillar]), { x: 0.2, y: 0, z: 0 });
ok("U7 inside a pillar too tall to top → the nearest free spot beside it, on the ground, unshoved there",
  s?.how === "nearby" && s.y === 0 && Math.hypot(s.x, s.z) <= 2.5 && (() => { const p = makeProbe([pillar])(s.x, s.y, s.z); return p.x === s.x && p.z === s.z; })(), s);

s = findFreeSpot(makeProbe([{ x0: -6, x1: 6, z0: -6, z1: 6, bottom: 0, top: 30 }]), { x: 0, y: 0, z: 0 });
ok(`U9 the nearby search ends at the last ring (${RINGS.at(-1)} m, the authority's one-step walk): inside a 12 m block → null`, s === null, s);

s = findFreeSpot(makeProbe([{ x0: -9, x1: 9, z0: -9, z1: 9, bottom: 1, top: 6.5 }]), { x: 0, y: 2, z: 0 });
ok(`U10 a top more than REACH (${REACH} m) up isn't taken: caught inside a block whose top is 4.5 m up, nothing near → null`, s === null, s);

s = findFreeSpot(makeProbe([storeys[0], { x0: -5, x1: 5, z0: -5, z1: 5, bottom: 4.4, top: 4.6 }]), { x: 0, y: 1.5, z: 0 }, { room: (_x, y) => y > 3 });
ok("U13 a top with no room on it is skipped (room is asked at each top): 2.8 refused, 4.6 taken", s?.how === "on-top" && Math.abs(s.y - 4.6) < 1e-9, s);

s = findFreeSpot(makeProbe([{ x0: -5, x1: 5, z0: -5, z1: 5, bottom: 2.2, top: 2.5 }]), { x: 0, y: 0, z: 0 }, { room: (_x, y) => y > 1 });
ok("U14 no room where you stand is being inside something: the search runs (onto the roof over you)", s?.how === "on-top" && Math.abs(s.y - 2.5) < 1e-9, s);

s = findFreeSpot(makeProbe([{ x0: -0.6, x1: 0.6, z0: -0.6, z1: 0.6, bottom: 2.5, top: 3 }, { x0: -0.5, x1: 0.5, z0: -0.5, z1: 0.5, bottom: 3, top: 40 }]), { x: 0.1, y: 3, z: 0 });
ok("U15 'nearby' stays within a step of your height: inside a post on a small deck 3 m up, every spot off the deck is a fall → null", s === null, s);

s = findFreeSpot(makeProbe([], 1), { x: 0, y: 0.5, z: 0 });
ok("U16 feet below the ground (half a metre into it) aren't free → up onto it, within a step", s !== null && s.how !== "free" && Math.abs(s.y - 1) < 1e-9, s);

s = findFreeSpot(makeProbe([]), { x: 0, y: 2, z: 0 });
ok("U17 a body hanging 2 m over the ground isn't standing: not 'free'", s?.how !== "free", s);

s = findFreeSpot(makeProbe([{ x0: 0, x1: 2, z0: -2, z1: 2, bottom: 0, top: 3 }]), { x: -0.25, y: 0, z: 0 });
ok("U18 a body the wall shoves even 7 cm isn't free → the nearest spot that isn't shoved", s?.how === "nearby", s);

done();
