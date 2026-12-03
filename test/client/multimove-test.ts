// multimove-test — the rest of the selection follows a drag (client/lib/edit/multimove.js; R gym 10-17 21:40).
// Headless: real three, stubbed world/net/colliders/writes (multimove-test-stub.mjs), the real selection store.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/multimove-test.ts
import { fileURLToPath } from "node:url";
import { plugin } from "bun";
import * as THREE from "three";
import { stubResolve } from "../harness/stub.ts";
import { suite } from "../gate/suite.ts";
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
plugin({ name: "multimove-test-stubs", setup(b) {
  stubResolve(b, /^\.\.\/(world|net|colliders|core)\.js$/, () => ({ path: here("../stubs/multimove-test-stub.mjs") }));
  stubResolve(b, /^\.\/(writes|inspect)\.js$/, () => ({ path: here("../stubs/multimove-test-stub.mjs") }));
} });

const stub: any = await import("../stubs/multimove-test-stub.mjs");
const Sel = await import("../../client/lib/edit/selection.js");
const MM = await import("../../client/lib/edit/multimove.js");

const { check, done } = suite("multimove");
const near = (a: number[], b: number[], e = 1e-6) => a.every((v, i) => Math.abs(v - b[i]) < e);
const scene = new THREE.Scene();
function thing(id: string, pos: number[], parent: THREE.Object3D = scene) {
  const o = new THREE.Object3D(); o.userData.entityId = id; o.position.set(pos[0], pos[1], pos[2]); parent.add(o);
  o.updateMatrixWorld(true); stub.entities.set(id, o); return o;
}

console.log("MULTIMOVE — the selection follows the dragged thing");
const a = thing("a", [0, 0, 0]), b = thing("b", [5, 0, 0]), c = thing("c", [0, 0, 5]);
const rider = thing("rider", [0, 1, 0], b);

Sel.set(["a", "b", "rider"]);
let f = MM.followersOf("a");
check("a follower riding another selected thing is left out (never moved twice)", f.ids.join() === "b", JSON.stringify(f));
check("one thing selected: no followers", (Sel.set(["a"]), MM.followersOf("a").ids.length === 0));
Sel.set(["a", "b", "c"]);
f = MM.followersOf("a", (id) => id !== "c");
check("a follower the gesture can't take is skipped and named", f.ids.join() === "b" && f.skipped.join() === "c", JSON.stringify(f));
// a selected thing with no object (not drawn yet, or gone) is asked like any other, so the gesture's test skips and names it,
// never drops it unsaid (bot review of f60a13524, `3`)
Sel.set(["a", "b", "ghost"]);
f = MM.followersOf("a", (id) => !!stub.entities.get(id));
check("a selected thing with no object is skipped and named, not dropped", f.ids.join() === "b" && f.skipped.join() === "ghost", JSON.stringify(f));
// …unless its record rides a thing that moves (not drawn yet, under the lead): it rides, as a drawn one would (cold read of aed2465c3)
stub.records.set("unborn", { parent: { to: "b" } });
Sel.set(["b", "unborn"]);
f = MM.followersOf("b", (id) => !!stub.entities.get(id));
check("a selected thing with no object whose record rides the lead rides it: neither a follower nor skipped", f.ids.length === 0 && f.skipped.length === 0, JSON.stringify(f));
// …and one riding a FOLLOWER (not the lead) rides it too: drawn things are decided first, so the follower is among those that
// move by the time the undrawn one is asked (cold read of abcad3d6b)
Sel.set(["a", "b", "unborn"]);
f = MM.followersOf("a", (id) => !!stub.entities.get(id));
check("a selected thing with no object whose record rides a follower rides it: the follower follows, nothing skipped", f.ids.join() === "b" && f.skipped.length === 0, JSON.stringify(f));
stub.records.delete("unborn");
const ok = () => true;   // every carrier here can take the gesture (the real test, takes, reads the fold)
// a thing grabbed with a selected ancestor doesn't lead: the topmost selected ancestor does, and the grabbed thing rides it,
// whichever was selected first (Unity, Blender; Rab, #352: "if I select the chair THEN shift-select the table, it only moves the chair")
check("the rider grabbed with its carrier selected after it: the carrier leads", (Sel.set(["rider", "b"]), MM.leadOf("rider", "move", ok)) === "b", MM.leadOf("rider", "move", ok));
check("…and with the carrier selected first, the same", (Sel.set(["b", "rider"]), MM.leadOf("rider", "move", ok)) === "b", MM.leadOf("rider", "move", ok));
f = (Sel.set(["rider", "b"]), MM.followersOf(MM.leadOf("rider", "move", ok)));
check("…and the rider follows by riding it: no follower moved on its own, nothing skipped", f.ids.length === 0 && f.skipped.length === 0, JSON.stringify(f));
check("…but a carrier the gesture can't take doesn't lead: the grabbed thing does, and the carrier is skipped and named", (Sel.set(["rider", "b"]), MM.leadOf("rider", "move", (id) => id !== "b")) === "rider"
  && JSON.stringify(MM.followersOf("rider", (id) => id !== "b")) === JSON.stringify({ ids: [], skipped: ["b"] }), JSON.stringify(MM.followersOf("rider", (id) => id !== "b")));
check("…and under the pivot or select tool nothing is promoted: the grabbed thing is the lead", (Sel.set(["rider", "b"]), MM.leadOf("rider", "pivot", ok)) === "rider" && MM.leadOf("rider", "select", ok) === "rider");
check("a thing with no selected ancestor leads itself", (Sel.set(["a", "rider"]), MM.leadOf("rider", "move", ok)) === "rider" && MM.leadOf("a", "move", ok) === "a");
check("the hint for a skip names the gesture", MM.skippedHint(1, "rotate") === "1 selected thing can't rotate this way, so it stays where it is.", MM.skippedHint(1, "rotate"));
check("…and a skip of several reads in the plural", MM.skippedHint(2, "scale") === "2 selected things can't resize this way, so they stay where they are.", MM.skippedHint(2, "scale"));
const rider2 = thing("rider2", [0, 2, 0], b);
const deep = thing("deep", [0, 1, 0], rider);
Sel.set(["deep", "rider", "b", "rider2"]);
check("the TOPMOST selected ancestor leads (a thing two deep, its parent and grandparent selected): the grandparent", MM.leadOf("deep", "move", ok) === "b", MM.leadOf("deep", "move", ok));
f = MM.followersOf(MM.leadOf("deep", "move", ok));
check("...and everything under it rides it: no follower moved on its own", f.ids.length === 0, JSON.stringify(f));
rider.remove(deep); stub.entities.delete("deep");
Sel.set(["a", "b", "rider"]);
f = MM.followersOf("a", (id) => id !== "b");
check("a thing under a selected carrier the gesture can't take follows on its own", f.ids.join() === "rider" && f.skipped.join() === "b", JSON.stringify(f));
b.remove(rider2); stub.entities.delete("rider2");

// move: every follower moves by the lead's world delta
Sel.set(["a", "b", "c"]);
let st = MM.begin("a", MM.followersOf("a").ids);
a.position.set(1, 2, 3); a.updateMatrixWorld(true);
MM.apply(st, "move");
check("move: each follower moves by the lead's world delta", near(b.position.toArray(), [6, 2, 3]) && near(c.position.toArray(), [1, 2, 8]), JSON.stringify([b.position, c.position]));
check("...and each moved follower's collider is re-indexed", stub.reindexed.includes("b") && stub.reindexed.includes("c"), JSON.stringify(stub.reindexed));

// the rider selected too (ahead of its carrier, so a rider moved on its own would then be carried: twice)
a.position.set(0, 0, 0); b.position.set(5, 0, 0); [a, b].forEach((o) => o.updateMatrixWorld(true));
Sel.set(["a", "rider", "b"]);
const rw0 = rider.getWorldPosition(new THREE.Vector3());
st = MM.begin("a", MM.followersOf("a").ids);
a.position.set(1, 2, 3); a.updateMatrixWorld(true);
MM.apply(st, "move");
const rw1 = rider.getWorldPosition(new THREE.Vector3());
check("...and a selected rider rides its carrier: its world moves by the delta once, its local is unchanged",
  near(rw1.toArray(), rw0.clone().add(new THREE.Vector3(1, 2, 3)).toArray()) && near(rider.position.toArray(), [0, 1, 0]), JSON.stringify({ rw0, rw1, local: rider.position }));

// a follower under an UNSELECTED carrier (moved and turned): the world delta enters its parent's frame
const carrier = thing("carrier", [10, 0, 0]); carrier.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2); carrier.updateMatrixWorld(true);
const kid = thing("kid", [1, 0, 0], carrier);
a.position.set(0, 0, 0); a.updateMatrixWorld(true);
Sel.set(["a", "kid"]);
const kw0 = kid.getWorldPosition(new THREE.Vector3());
st = MM.begin("a", MM.followersOf("a").ids);
a.position.set(1, 2, 3); a.updateMatrixWorld(true);
MM.apply(st, "move");
const kw1 = kid.getWorldPosition(new THREE.Vector3());
check("move: a follower under a turned, unselected carrier moves by the world delta (its local position in the carrier's frame)",
  near(kw1.toArray(), kw0.clone().add(new THREE.Vector3(1, 2, 3)).toArray()), JSON.stringify({ kw0, kw1, local: kid.position }));

// rotate about each follower's OWN origin (no pivot comp): it turns in place
a.position.set(0, 0, 0); b.position.set(5, 0, 0); c.position.set(0, 0, 5); [a, b, c].forEach((o) => { o.quaternion.identity(); o.updateMatrixWorld(true); });
st = MM.begin("a", ["b", "c"]);
a.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2); a.updateMatrixWorld(true);
MM.apply(st, "rotate", "world");
const yaw = (o: THREE.Object3D) => new THREE.Euler().setFromQuaternion(o.quaternion, "YXZ").y;
check("rotate, no shared centre (individual origins): each follower turns by the lead's turn about its own origin, staying where it is", near(b.position.toArray(), [5, 0, 0]) && Math.abs(yaw(b) - Math.PI / 2) < 1e-6, JSON.stringify({ p: b.position, yaw: yaw(b) }));

// a world-axes group turn goes about ONE shared centre, the average of the things' pivot points (Godot, Blender Median Point,
// Unity Center: the default nearly everywhere; Rab, #352), and the lead and every follower turn as one rigid body
{
  const Y = new THREE.Vector3(0, 1, 0), R = new THREE.Quaternion().setFromAxisAngle(Y, Math.PI / 2);
  const reset = () => { a.position.set(0, 0, 0); b.position.set(5, 0, 0); c.position.set(0, 0, 5); [a, b, c].forEach((o) => { o.quaternion.identity(); o.updateMatrixWorld(true); }); };
  reset();
  const C = new THREE.Vector3(5 / 3, 0, 5 / 3);
  const centre = MM.turnAbout?.("a", ["b", "c"], "world", false);
  check("turnAbout: a world-axes group turn goes about the average of the things' pivot points", !!centre && near(centre.toArray(), C.toArray()), JSON.stringify(centre));
  const pv2 = thing("pv2", [5, 0, 0]); stub.bags.set("pv2", { pivot: { pos: [1, 0, 0] } });
  const withPiv = MM.turnAbout?.("a", ["pv2"], "world", false);
  check("…a thing's pivot comp counts, not its origin (a at 0,0,0; pv2's pivot at 6,0,0: centre 3,0,0)", !!withPiv && near(withPiv.toArray(), [3, 0, 0]), JSON.stringify(withPiv));
  stub.bags.delete("pv2"); scene.remove(pv2); stub.entities.delete("pv2");
  check("…and with individual origins on, or in object axes, there is no shared centre: each turns about its own",
    !!MM.turnAbout && MM.turnAbout("a", ["b", "c"], "world", true) === null && MM.turnAbout("a", ["b", "c"], "object", false) === null);

  const orbit = (p: number[]) => new THREE.Vector3(...p).sub(C).applyQuaternion(R).add(C).toArray();
  const g = MM.begin("a", ["b", "c"], C);
  a.position.sub(C).applyQuaternion(R).add(C); a.quaternion.premultiply(R); a.updateMatrixWorld(true);
  MM.apply(g, "rotate", "world");
  check("rotate, world axes, about the shared centre: each follower orbits it with the lead and turns by the same Δ",
    near(b.position.toArray(), orbit([5, 0, 0])) && near(c.position.toArray(), orbit([0, 0, 5])) && Math.abs(yaw(b) - Math.PI / 2) < 1e-6 && Math.abs(yaw(c) - Math.PI / 2) < 1e-6,
    JSON.stringify({ b: b.position, c: c.position, want: [orbit([5, 0, 0]), orbit([0, 0, 5])] }));
  const off = (p: THREE.Object3D, q: THREE.Object3D) => p.position.clone().sub(q.position).toArray();
  const turned = (v: number[]) => new THREE.Vector3(...v).applyQuaternion(R).toArray();
  check("…so the group keeps its shape: every offset between two of them is the start offset, turned",
    near(off(b, a), turned([5, 0, 0])) && near(off(c, a), turned([0, 0, 5])) && near(off(c, b), turned([-5, 0, 5])), JSON.stringify({ ba: off(b, a), ca: off(c, a), cb: off(c, b) }));
  // what other viewers get: each follower's last relayed sample, and the write its release sends, carry that orbited pose
  stub.drags.length = 0; MM.end(g);
  const last = (id: string) => stub.drags.find((d: any[]) => d[0] === id);
  const wrote = MM.ops(g, (id: string, o: THREE.Object3D) => ({ ops: [{ id, pos: o.position.toArray(), q: o.quaternion.toArray() }] }));
  const w = (id: string) => wrote.ops.find((x: any) => x.id === id);
  check("…and others see the same: each follower's last relayed sample and its write carry the orbited pose and the turn",
    near(last("b")?.[1] ?? [NaN], orbit([5, 0, 0])) && near(last("c")?.[1] ?? [NaN], orbit([0, 0, 5])) && near(last("b")?.[3] ?? [NaN], R.toArray())
      && near(w("b")?.pos ?? [NaN], orbit([5, 0, 0])) && near(w("c")?.pos ?? [NaN], orbit([0, 0, 5])) && near(w("c")?.q ?? [NaN], R.toArray()),
    JSON.stringify({ drags: stub.drags, wrote: wrote.ops }));
  stub.drags.length = 0;

  reset();
  const lg = MM.begin("a", ["b", "c"], C);
  a.quaternion.copy(R); a.updateMatrixWorld(true);
  MM.apply(lg, "rotate", "local");
  check("rotate, own axes, a shared centre given: each follower still turns in place about its own axes (Godot's local space)",
    near(b.position.toArray(), [5, 0, 0]) && near(c.position.toArray(), [0, 0, 5]) && Math.abs(yaw(b) - Math.PI / 2) < 1e-6, JSON.stringify({ b: b.position, c: c.position }));
  reset();
  const sg = MM.begin("a", ["b"], C);
  a.scale.set(2, 2, 2); a.updateMatrixWorld(true);
  MM.apply(sg, "scale");
  check("scale, a shared centre given: each follower still sizes about its own pivot (a group scale is out of scope)", near(b.position.toArray(), [5, 0, 0]) && near(b.scale.toArray(), [2, 2, 2]), JSON.stringify({ p: b.position, s: b.scale }));
  a.scale.set(1, 1, 1); b.scale.set(1, 1, 1);
  reset();
  b.quaternion.setFromAxisAngle(Y, Math.PI / 2); b.updateMatrixWorld(true); c.quaternion.setFromAxisAngle(Y, Math.PI / 2); c.updateMatrixWorld(true);
}

// scale: × the lead's ratio, about its own origin
[a, b].forEach((o) => { o.quaternion.identity(); o.scale.set(1, 1, 1); o.updateMatrixWorld(true); });
st = MM.begin("a", ["b"]);
a.scale.set(2, 2, 2); a.updateMatrixWorld(true);
MM.apply(st, "scale");
check("scale: a follower scales by the lead's ratio in place", near(b.scale.toArray(), [2, 2, 2]) && near(b.position.toArray(), [5, 0, 0]), JSON.stringify({ s: b.scale, p: b.position }));

// a `pivot` comp: a turn and a size go about the follower's pivot, not its origin
const pv = thing("pv", [5, 0, 0]); stub.bags.set("pv", { pivot: { pos: [1, 0, 0] } });
[a].forEach((o) => { o.position.set(0, 0, 0); o.quaternion.identity(); o.scale.set(1, 1, 1); o.updateMatrixWorld(true); });
let sp = MM.begin("a", ["pv"]);
a.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2); a.updateMatrixWorld(true);
MM.apply(sp, "rotate", "world");
check("rotate: a follower with a pivot swings about it (pivot at +1 x: origin 5,0,0 → 6,0,1)", near(pv.position.toArray(), [6, 0, 1]), JSON.stringify(pv.position));
pv.position.set(5, 0, 0); pv.quaternion.identity(); pv.updateMatrixWorld(true); a.quaternion.identity(); a.updateMatrixWorld(true);
sp = MM.begin("a", ["pv"]);
a.scale.set(2, 2, 2); a.updateMatrixWorld(true);
MM.apply(sp, "scale");
check("scale: a follower with a pivot grows about it (pivot at +1 x, ×2: origin 5,0,0 → 4,0,0)", near(pv.position.toArray(), [4, 0, 0]) && near(pv.scale.toArray(), [2, 2, 2]), JSON.stringify({ p: pv.position, s: pv.scale }));
a.scale.set(1, 1, 1); a.updateMatrixWorld(true); stub.bags.delete("pv");

// rotate in own axes: each follower turns by the lead's LOCAL turn about its OWN axes (q·Δl), not the world turn (Δw·q)
const tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2), roll = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
pv.position.set(5, 0, 0); pv.quaternion.copy(tilt); pv.scale.set(1, 1, 1); pv.updateMatrixWorld(true);
a.quaternion.copy(roll); a.updateMatrixWorld(true);
sp = MM.begin("a", ["pv"]);
a.quaternion.copy(roll).multiply(turn); a.updateMatrixWorld(true);   // the lead turns 90° about its own up
MM.apply(sp, "rotate", "local");
const want = tilt.clone().multiply(turn);
check("rotate, own axes: a follower turns about its own up by the lead's local turn", pv.quaternion.angleTo(want) < 1e-6 && near(pv.position.toArray(), [5, 0, 0]), JSON.stringify({ q: pv.quaternion.toArray(), want: want.toArray() }));
a.quaternion.identity(); a.updateMatrixWorld(true);

// release: the followers' writes come back for one batch, each with its start components as the expect base
const out = MM.ops(st, (id: string) => ({ ops: [{ op: "set", id }] }));
check("ops: one write per follower, with its start components for the expect", out.ops.length === 1 && out.ops[0].id === "b" && !!out.base.b, JSON.stringify(out));
// a follower whose object is gone by the release (deleted by someone else, its object retired) is an error, not a silent skip:
// the group is one act, so the release writes none of it (bot #352 `1`)
stub.entities.delete("b");
const gone = MM.ops(st, (id: string) => ({ ops: [{ op: "set", id }] }));
stub.entities.set("b", b);
check("ops: a follower whose object went away mid-drag is an error, so the release writes nothing", gone.errors.length === 1, JSON.stringify(gone));
// a surface's opsFor that finds no record for a follower (the gizmo's foldRecord: it left the fold) returns null: that is the
// same vanished follower, an error, not a silent skip that writes the rest of the group (Winifred, #352)
const norec = MM.ops(st, () => null);
check("ops: a follower its surface finds no record for (opsFor gives null) is an error too", norec.errors.length === 1 && norec.errors[0] === MM.GONE && norec.ops.length === 0, JSON.stringify(norec));
// a follower whose object vanished between the press and the arm (begin): the round-4 rule holds from the start, so the release
// writes nothing for the group, rather than the lead and the rest without it
Sel.set(["a", "b", "c"]);
stub.entities.delete("c");
const early = MM.begin("a", ["b", "c"]);
stub.entities.set("c", c);
a.position.set(0.5, 0, 0); a.updateMatrixWorld(true); MM.apply(early, "move");
const earlyOps = early && MM.ops(early, (id: string) => ({ ops: [{ op: "set", id }] }));
check("begin: a follower gone before the arm stays in the gesture, so the release is an error and writes nothing",
  !!early && earlyOps.errors.length === 1 && near(c.position.toArray(), [0, 0, 5]), JSON.stringify({ followers: early?.followers.map((f: any) => f.id), earlyOps, c: c.position.toArray() }));
a.position.set(0, 0, 0); a.updateMatrixWorld(true);

// relay budget: ten followers share RELAY_PER_TICK samples a tick, round-robin, so a drag stays under the server's cap
const many = Array.from({ length: 10 }, (_, i) => thing(`m${i}`, [i, 0, 10]).userData.entityId);
st = MM.begin("a", many);
stub.drags.length = 0; const perTick: number[] = [];
for (let t = 0; t < 10; t++) { st.lastSent = performance.now() - MM.RELAY_MS;   // every apply is exactly one relay tick
  const n = stub.drags.length; a.position.x += 0.1; a.updateMatrixWorld(true); MM.apply(st, "move"); perTick.push(stub.drags.length - n); }
const covered = new Set(stub.drags.map((d: any[]) => d[0]));
check("relay: ten followers send RELAY_PER_TICK samples every tick", perTick.every((n) => n === MM.RELAY_PER_TICK), JSON.stringify(perTick));
check("...round-robin, so every follower is relayed once in ten ticks", covered.size === 10, JSON.stringify([...covered]));
stub.drags.length = 0; MM.end(st);
check("end: a last sample for the lead and every follower", stub.drags.length === 11 && stub.drags[0][0] === "a" && stub.drags.every((d: any[]) => d[4]?.end), `${stub.drags.length}`);
check("G3-029 end: every last sample carries its thing's size, so a watcher of a group scale sees where it stopped", stub.drags.every((d: any[]) => Array.isArray(d[4]?.scale) && d[4].scale.length === 3), JSON.stringify(stub.drags.map((d: any[]) => d[4])));
// the cap, by behaviour: MAX_GROUP − 1 followers driven through apply on a real frame clock (10 to 144 Hz, ±1 ms jitter: the
// relay's samples land on frames), each relayed again before its claim lapses (CLAIM_MS)
{ const realNow = performance.now; let clock = 0; (performance as any).now = () => clock;
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const fol = Array.from({ length: MM.MAX_GROUP - 1 }, (_, i) => thing(`cap${i}`, [i, 0, 20]).userData.entityId);
  const worst: Record<string, number> = {};
  for (const hz of [10, 16, 17, 18, 19, 20, 50, 60, 144]) {
    clock = 1000; a.position.set(0, 0, 0); a.updateMatrixWorld(true);
    const cst = MM.begin("a", fol); cst.lastSent = clock; const last = new Map(fol.map((id) => [id, clock])); let gap = 0;
    stub.drags.length = 0;
    while (clock < 21000) {
      clock += 1000 / hz + (rnd() * 2 - 1);   // ±1 ms of frame jitter
      a.position.x += 0.01; a.updateMatrixWorld(true);
      const n = stub.drags.length; MM.apply(cst, "move");
      for (const d of stub.drags.slice(n)) { gap = Math.max(gap, clock - last.get(d[0])!); last.set(d[0], clock); }
    }
    for (const id of fol) gap = Math.max(gap, clock - last.get(id)!);
    worst[hz] = Math.round(gap);
  }
  (performance as any).now = realNow;
  check(`the cap: ${MM.MAX_GROUP - 1} followers on a jittered 10–144 Hz frame clock are each relayed within CLAIM_MS (${MM.CLAIM_MS} ms)`,
    Object.values(worst).every((g) => g <= MM.CLAIM_MS), JSON.stringify({ cap: MM.MAX_GROUP, worstGapMs: worst }));
  for (const id of fol) { stub.entities.get(id).removeFromParent(); stub.entities.delete(id); }
}

// a gesture's generation is edit/writes.js's now (hold, putBack): its rows are editcommit-test's GEN rows, on the real module

done();
