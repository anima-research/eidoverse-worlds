/**
 * Effective-transform test (#82): where a thing ACTUALLY is, composed from its fold record and its mount chain, or a
 * refusal naming the first link that can't be vouched for. Pure module, no servers; time is an argument.
 *
 * Run: bun test/mcpl/effective-mcpl-test.ts
 *
 * Expected values are worked by hand from the composition rules (three.js's rotation convention: +90° about Y takes
 * +X to -Z, +90° about X takes +Y to +Z), never read back from the code under test.
 */

import { effectiveWorldTransform, type EffectiveView } from "../../mcpl/effective.ts";

let failures = 0;
const check = (label: string, ok: boolean, detail?: string) => {
  console.log(ok ? `  \x1b[32m✓\x1b[0m ${label}` : `  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`);
  if (!ok) failures++;
};
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;
const near3 = (a: number[] | undefined, b: number[], eps = 1e-6) => !!a && a.length === 3 && a.every((v, i) => near(v, b[i], eps));
const S = Math.SQRT1_2;
const qY90 = [0, S, 0, S], qX90 = [S, 0, 0, S];   // [x, y, z, w]

/** A view over plain records: things by id, mounts by id. */
function view(things: Record<string, any>, mounts: Record<string, any> = {}): EffectiveView {
  return { entity: (id) => things[id], mount: (id) => mounts[id] };
}
const at = (id: string, v: EffectiveView) => effectiveWorldTransform(id, v, 0);
const show = (r: unknown) => JSON.stringify(r);

console.log("unmounted");
{
  const r = at("a", view({ a: { pos: [1, 2, 3], yaw: Math.PI / 2, scale: 2 } }));
  check("a thing stands at its folded pos, turned by its yaw", r.ok && near3(r.pos, [1, 2, 3]) && near(r.yaw, Math.PI / 2) && r.quat.every((v, i) => near(v, qY90[i])), show(r));
  check("a uniform scale is three of itself", r.ok && r.scale === 2 && near3(r.scale3, [2, 2, 2]), show(r));
}
{
  const r = at("a", view({ a: { pos: [0, 0, 0], yaw: 0, q: qX90 } }));
  check("a stored rotation (q) is the thing's whole orientation, not its yaw alone", r.ok && r.quat.every((v, i) => near(v, qX90[i])), show(r));
}
{
  const r = at("a", view({ a: { pos: [0, 0, 0], yaw: 0, scale: 1, scale3: [2, 3, 4] } }));
  check("a stretched thing keeps its per-axis scale", r.ok && near3(r.scale3, [2, 3, 4]), show(r));
}

{
  // a part-carrying motion leaves the root where it rests (parts swing, roots stand still): its whole stored rotation too
  const r = at("a", view({ a: { pos: [0, 0, 0], yaw: 0, q: qX90, motion: { type: "pendulum", part: "door" } } }));
  check("a moving thing keeps its stored rotation as its base", r.ok && r.quat.every((v, i) => near(v, qX90[i])), show(r));
}
{
  // house 6340433633: a stored rotation through a WHOLE-root motion (the q hand-off to evalWholeMotion): an oscillate moves
  // the root along its axis and leaves its rotation as authored, the whole pitched q, not a heading rebuilt from yaw
  const r = at("a", view({ a: { pos: [0, 0, 0], yaw: 0, q: qX90, motion: { type: "oscillate", axis: [0, 1, 0], amp: 0.5, period: 4, phase: Math.PI / 2 } } }));
  check("a root moving as a whole keeps its stored rotation", r.ok && r.moving === "oscillate" && r.quat.every((v, i) => near(v, qX90[i])) && near(r.pos[1], 0.5), show(r));
}

console.log("mounted things");
{
  // parent at (10,0,0) turned +90° about Y at scale 2; the child's offset (1,0,0) is model-frame: ×2 → (2,0,0), then
  // turned: (0,0,-2). World: (10,0,-2).
  const r = at("c", view({ p: { pos: [10, 0, 0], yaw: Math.PI / 2, scale: 2 }, c: { pos: [99, 99, 99], yaw: 0 } }, { c: { to: "p", offset: [1, 0, 0] } }));
  check("a child rides its parent's frame: offset scaled, then turned", r.ok && near3(r.pos, [10, 0, -2]), show(r));
  check("never the child's own stale folded pos", r.ok && !near3(r.pos, [99, 99, 99]), show(r));
}
{
  // parent stretched (2,3,4), unturned: the offset (1,1,1) stretches per axis → (2,3,4) from the parent's origin
  const r = at("c", view({ p: { pos: [0, 0, 0], yaw: 0, scale: 1, scale3: [2, 3, 4] }, c: { pos: [0, 0, 0], yaw: 0, scale: 0.5 } }, { c: { to: "p", offset: [1, 1, 1] } }));
  check("a stretched parent stretches the offset per axis", r.ok && near3(r.pos, [2, 3, 4]), show(r));
  check("the child's scale composes per axis", r.ok && near3(r.scale3, [1, 1.5, 2]), show(r));
}
{
  // house 6340433633: a mounted child with its own per-axis scale (scale3Of), on a uniformly scaled parent: (1,2,3) × 2
  const r = at("c", view({ p: { pos: [0, 0, 0], yaw: 0, scale: 2 }, c: { pos: [0, 0, 0], yaw: 0, scale: 1, scale3: [1, 2, 3] } }, { c: { to: "p", offset: [0, 0, 0] } }));
  check("a mounted child's own scale3 composes with its parent's", r.ok && near3(r.scale3, [2, 4, 6]), show(r));
}
{
  // house 6340433633: a quarter turn on a stretched parent (2,3,4): +90° about Y takes the child's +X to the parent's −Z
  // and its +Z to +X, so the child's own axes are stretched (4,3,2), not (2,3,4)
  const r = at("c", view({ p: { pos: [0, 0, 0], yaw: 0, scale: 1, scale3: [2, 3, 4] }, c: { pos: [0, 0, 0], yaw: 0, scale: 1 } }, { c: { to: "p", offset: [0, 0, 0], yaw: Math.PI / 2 } }));
  check("a quarter-turned mount on a stretched parent swaps the stretched axes", r.ok && near3(r.scale3, [4, 3, 2]), show(r));
  // 45° on (2,1,1) mixes x and z, stretched unequally: a shear, answered with its exact position and flagged `sheared`, not refused; on (2,1,2) the turn sees one stretch
  const sh = at("c", view({ p: { pos: [0, 0, 0], yaw: 0, scale: 1, scale3: [2, 1, 1] }, c: { pos: [0, 0, 0], yaw: 0, scale: 1 } }, { c: { to: "p", offset: [1, 0, 0], yaw: Math.PI / 4 } }));
  check("a turned mount on an unequally stretched parent is answered with its exact position, flagged sheared (scale3 is the shear's diagonal), not refused",
    sh.ok && sh.sheared === true && near3(sh.pos, [2, 0, 0]), show(sh));
  const kid = at("k", view({ p: { pos: [0, 0, 0], yaw: 0, scale: 1, scale3: [2, 1, 1] }, c: { pos: [0, 0, 0], yaw: 0, scale: 1 }, k: { pos: [0, 0, 0], yaw: 0, scale: 1 } }, { c: { to: "p", offset: [1, 0, 0], yaw: Math.PI / 4 }, k: { to: "c", offset: [0, 0, 0], yaw: 0 } }));
  check("…and a thing mounted on that sheared one carries the flag down the chain", kid.ok && kid.sheared === true, show(kid));
  // the grandchild's offset goes through the whole sheared map diag(2,1,1)·R45: (1,0,0) → (√2, 0, −√2/2)
  const g = at("k", view({ p: { pos: [0, 0, 0], yaw: 0, scale: 1, scale3: [2, 1, 1] }, c: { pos: [0, 0, 0], yaw: 0, scale: 1 }, k: { pos: [0, 0, 0], yaw: 0, scale: 1 } }, { c: { to: "p", offset: [0, 0, 0], yaw: Math.PI / 4 }, k: { to: "c", offset: [1, 0, 0] } }));
  check("…and a thing mounted under a sheared link is placed through the whole shear, not its diagonal", g.ok && near3(g.pos, [Math.SQRT2, 0, -Math.SQRT1_2], 1e-9), show(g));
  const even = at("c", view({ p: { pos: [0, 0, 0], yaw: 0, scale: 1, scale3: [2, 1, 2] }, c: { pos: [0, 0, 0], yaw: 0, scale: 1 } }, { c: { to: "p", offset: [1, 0, 0], yaw: Math.PI / 4 } }));
  check("…and one turned within equally stretched axes is not", even.ok && !even.sheared && near3(even.scale3, [2, 1, 2]) && near3(even.pos, [2, 0, 0]), show(even));
  // a body there has no extent of its own: its position is exact, so it's answered
  const body = effectiveWorldTransform("b", { entity: (id) => (id === "p" ? { pos: [0, 0, 0], yaw: 0, scale: 1, scale3: [2, 1, 1] } : undefined), mount: (id) => (id === "b" ? { to: "p", offset: [1, 0, 0], yaw: Math.PI / 4 } : undefined) }, 0);
  check("…and a body seated there is still placed (its offset through the stretch)", body.ok && near3(body.pos, [2, 0, 0]), show(body));
}
{
  // parent pitched +90° about X (its stored q): the offset (0,1,0) turns to (0,0,1); by its yaw alone it stayed (0,1,0)
  const r = at("c", view({ p: { pos: [5, 0, 0], yaw: 0, q: qX90 }, c: { pos: [0, 0, 0], yaw: 0 } }, { c: { to: "p", offset: [0, 1, 0] } }));
  check("a pitched parent's rotation turns the offset", r.ok && near3(r.pos, [5, 0, 1]), show(r));
}

console.log("an open door (DESIGN-pivot-as-parent §8, PR 0)");
{
  const OPEN = { open: true, angle: Math.PI / 2 }, SHUT = { open: false, angle: Math.PI / 2 };
  const shutLeaf = at("leaf", view({ hinge: { pos: [9.5, 0, 0], yaw: 0, openable: SHUT }, leaf: { pos: [0, 0, 0], yaw: 0 } }, { leaf: { to: "hinge", offset: [0.5, 0, 0] } }));
  check("control: a leaf under a shut hinge stands 0.5 m out along the hinge's +X", shutLeaf.ok && near3(shutLeaf.pos, [10, 0, 0]) && near(shutLeaf.yaw, 0), show(shutLeaf));
  const pivotDoor = at("door", view({ door: { pos: [10, 0, 0], yaw: 0, pivot: { pos: [-0.5, 0, 0] }, openable: OPEN } }));
  check("a door open a quarter turn about its pivot is where the swing puts it", pivotDoor.ok && near3(pivotDoor.pos, [9.5, 0, -0.5]) && near(pivotDoor.yaw, Math.PI / 2), show(pivotDoor));
  const hinge = at("hinge", view({ hinge: { pos: [9.5, 0, 0], yaw: 0, openable: OPEN } }));
  check("an open hinge is turned a quarter turn where it stands", hinge.ok && near3(hinge.pos, [9.5, 0, 0]) && near(hinge.yaw, Math.PI / 2), show(hinge));
  const leaf = at("leaf", view({ hinge: { pos: [9.5, 0, 0], yaw: 0, openable: OPEN }, leaf: { pos: [0, 0, 0], yaw: 0 } }, { leaf: { to: "hinge", offset: [0.5, 0, 0] } }));
  check("a leaf under an open hinge is where the swing puts it", leaf.ok && near3(leaf.pos, [9.5, 0, -0.5]) && near(leaf.yaw, Math.PI / 2), show(leaf));
}

console.log("a mounted link's own motion and openable, in its parent's frame");
{
  const sameTurn = (q: number[], e: number[]) => near(Math.abs(q[0] * e[0] + q[1] * e[1] + q[2] * e[2] + q[3] * e[3]), 1);
  const OPEN = { open: true, angle: Math.PI / 2 }, SHUT = { open: false, angle: Math.PI / 2 };
  const frame = { pos: [10, 0, 0], yaw: -Math.PI / 2 }, inFrame = { door: { to: "frame", offset: [1, 0, 0] } };
  const shut = at("door", view({ frame, door: { pos: [0, 0, 0], yaw: 0, pivot: { pos: [-0.5, 0, 0] }, openable: SHUT } }, inFrame));
  check("control: a shut door mounted in a turned frame stands 1 m along the frame's +X", shut.ok && near3(shut.pos, [10, 0, 1]) && near(shut.yaw, -Math.PI / 2), show(shut));
  const open = at("door", view({ frame, door: { pos: [0, 0, 0], yaw: 0, pivot: { pos: [-0.5, 0, 0] }, openable: OPEN } }, inFrame));
  check("an open door mounted in a turned frame swings about its pivot in the frame's frame", open.ok && near3(open.pos, [10.5, 0, 0.5]) && near(open.yaw, 0), show(open));
  const spin = { type: "spin", degPerSec: 90, t0: 0 };
  const rider = effectiveWorldTransform("spinner", view({ carrier: { pos: [0, 0, 0], yaw: 0, motion: spin }, spinner: { pos: [0, 0, 0], yaw: 0, motion: spin } }, { spinner: { to: "carrier", offset: [2, 0, 0] } }), 1000);
  check("a spinner on a spinning carrier is carried a quarter turn and spins a quarter turn more on it", rider.ok && near3(rider.pos, [0, 0, -2]) && sameTurn(rider.quat, [0, 1, 0, 0]) && rider.moving === "spin", show(rider));
  const both = effectiveWorldTransform("link", view({ frame: { pos: [0, 0, 0], yaw: 0 }, link: { pos: [0, 0, 0], yaw: 0, motion: spin, openable: { open: true, angle: -Math.PI / 2 } } }, { link: { to: "frame", offset: [2, 0, 0] } }), 1000);
  check("a mounted link with motion and an open openable follows its motion, as the client draws it", both.ok && near3(both.pos, [2, 0, 0]) && near(both.yaw, Math.PI / 2) && both.moving === "spin", show(both));
  // own scale 2 makes the pivot [-1, 0, 0] in the frame's units: local (0, 0, -1), and the frame's ×3 makes it -3 m
  const big = at("door", view({ frame: { pos: [10, 0, 0], yaw: 0, scale: 3 }, door: { pos: [0, 0, 0], yaw: 0, scale: 2, pivot: { pos: [-0.5, 0, 0] }, openable: OPEN } }, inFrame));
  check("a scaled door in a scaled frame swings about its pivot scaled by its own size only", big.ok && near3(big.pos, [10, 0, -3]) && near(big.yaw, Math.PI / 2), show(big));
  const slid = at("door", view({ door: { pos: [10, 0, 0], yaw: Math.PI / 2, openable: { open: true, slide: [1, 0, 0] } } }));
  check("an open sliding door moves along its own +X and keeps its turn", slid.ok && near3(slid.pos, [10, 0, -1]) && near(slid.yaw, Math.PI / 2), show(slid));
  const slidIn = at("door", view({ frame, door: { pos: [0, 0, 0], yaw: 0, openable: { open: true, slide: [0, 0, 2] } } }, inFrame));
  check("an open sliding door mounted in a turned frame slides along the frame's axes", slidIn.ok && near3(slidIn.pos, [8, 0, 1]) && near(slidIn.yaw, -Math.PI / 2), show(slidIn));
  const lid = at("chest", view({ chest: { pos: [10, 0, 0], yaw: 0, pivot: { pos: [-0.5, 0, 0] }, openable: { open: true, angle: Math.PI / 2, part: "lid" } } }));
  check("an openable that moves a part of the model leaves the thing where it stands", lid.ok && near3(lid.pos, [10, 0, 0]) && near(lid.yaw, 0), show(lid));
  const blank = at("door", view({ door: { pos: [10, 0, 0], yaw: 0, pivot: { pos: [-0.5, 0, 0] }, openable: { open: true, angle: Math.PI / 2, part: "" } } }));
  check("an openable with an empty part name opens the whole thing, as the browser reads it", blank.ok && near3(blank.pos, [9.5, 0, -0.5]) && near(blank.yaw, Math.PI / 2), show(blank));
  const bob = effectiveWorldTransform("bob", view({ frame: { pos: [0, 0, 0], yaw: 0 }, bob: { pos: [0, 0, 0], yaw: 0, motion: { type: "oscillate", axis: [0, 1, 0], amp: 0.5, period: 4, t0: 0 } } }, { bob: { to: "frame", offset: [1, 0, 0], q: qX90 } }), 1000);
  check("a motion that doesn't turn keeps a pitched mount's rotation", bob.ok && near3(bob.pos, [1, 0.5, 0]) && sameTurn(bob.quat, qX90), show(bob));
}

console.log("refusals (nesting and a cycle: effective-test)");
{
  const r = at("nobody", view({}));
  check("an unknown id is refused", !r.ok && r.link === "nobody", show(r));
}
{
  const r = at("s", view({ h: { pos: [0, 0, 0], yaw: 0 }, s: { pos: [0, 0, 0], socket: { name: "grip", part: "arm" } } }, { s: { to: "h" } }));
  check("a socket riding a model part is refused, naming its host", !r.ok && r.link === "h" && /part "arm"/.test(r.why), show(r));
}
{
  const r = at("c", view({ p: { pos: [NaN, 0, 0], yaw: 0 }, c: { pos: [0, 0, 0] } }, { c: { to: "p" } }));
  check("a non-finite parent refuses the whole chain at the parent", !r.ok && r.link === "p", show(r));
}

console.log("bodies");
{
  // a body (no thing record) on a socket entity, no offset: the socket's own origin; no profile, so declared approximate
  const r = at("Ann", view({ seat: { pos: [4, 0, 4], yaw: 0 } }, { Ann: { to: "seat" } }));
  check("a seated body sits at its socket's origin", r.ok && near3(r.pos, [4, 0, 4]), show(r));
  check("with no seat profile, the composition says it's approximate", r.ok && r.seat?.state === "approximate", show(r));
}

console.log(failures ? `\x1b[31m${failures} failed\x1b[0m` : "\x1b[32mall checks passed\x1b[0m");
process.exit(failures ? 1 : 0);
