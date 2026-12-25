import { fileURLToPath } from "node:url";
import { plugin } from "bun";
import * as THREE from "three";
import { stubResolve } from "../harness/stub.ts";
import { suite } from "../gate/suite.ts";
import { CLAIM_MS } from "../../shared/live-edit.js";
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
plugin({ name: "multi-move-test-stubs", setup(b) {
  stubResolve(b, /^\.\.\/(world|net|colliders|core)\.js$/, () => ({ path: here("../stubs/multi-move-test-stub.mjs") }));
  stubResolve(b, /^\.\/(writes|inspect)\.js$/, () => ({ path: here("../stubs/multi-move-test-stub.mjs") }));
} });

const stub: any = await import("../stubs/multi-move-test-stub.mjs");
const Sel = await import("../../client/lib/edit/selection.js");
const MM = await import("../../client/lib/edit/multi-move.js");

const { check, done } = suite("multi-move");
const near = (a: number[], b: number[], e = 1e-6) => a.every((v, i) => Math.abs(v - b[i]) < e);
const scene = new THREE.Scene();
function thing(id: string, pos: number[], parent: THREE.Object3D = scene) {
  const o = new THREE.Object3D(); o.userData.entityId = id; o.position.set(pos[0], pos[1], pos[2]); parent.add(o);
  o.updateMatrixWorld(true); stub.entities.set(id, o);
  const to = parent.userData?.entityId; stub.records.set(id, to ? { parent: { to } } : {});
  return o;
}
function gone(id: string) { stub.entities.get(id)?.removeFromParent(); stub.entities.delete(id); stub.records.delete(id); }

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
Sel.set(["a", "b", "ghost"]);
f = MM.followersOf("a", (id) => !!stub.entities.get(id));
check("a selected thing with no object is skipped and named, not dropped", f.ids.join() === "b" && f.skipped.join() === "ghost", JSON.stringify(f));
stub.records.set("unborn", { parent: { to: "b" } });
Sel.set(["b", "unborn"]);
f = MM.followersOf("b", (id) => !!stub.entities.get(id));
check("a selected thing with no object whose record rides the lead rides it: neither a follower nor skipped", f.ids.length === 0 && f.skipped.length === 0, JSON.stringify(f));
Sel.set(["a", "b", "unborn"]);
f = MM.followersOf("a", (id) => !!stub.entities.get(id));
check("a selected thing with no object whose record rides a follower rides it: the follower follows, nothing skipped", f.ids.join() === "b" && f.skipped.length === 0, JSON.stringify(f));
stub.records.delete("unborn");
const ok = () => true;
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
gone("deep");
Sel.set(["a", "b", "rider"]);
f = MM.followersOf("a", (id) => id !== "b");
check("a thing under a selected carrier the gesture can't take follows on its own", f.ids.join() === "rider" && f.skipped.join() === "b", JSON.stringify(f));
gone("rider2");

{
  const car = thing("car", [5, 0, 0]), kid = thing("kid", [5, 1, 0]); stub.records.set("kid", { parent: { to: "car" } });
  Sel.set(["a", "car", "kid"]); const fk = MM.followersOf("a"); Sel.set(["kid", "car"]); const lk = MM.leadOf("kid", "move", ok);
  check("ancestry is the log's, not three's tree: a rider whose carrier's model is mid-swap (three has it at the root) still rides, and its carrier still leads",
    fk.ids.join() === "car" && lk === "car", JSON.stringify({ followers: fk.ids, lead: lk }));
  gone("kid"); gone("car");
}

const Y = new THREE.Vector3(0, 1, 0);
const yaw = (o: THREE.Object3D) => new THREE.Euler().setFromQuaternion(o.quaternion, "YXZ").y;
const reset = () => { for (const [o, p] of [[a, [0, 0, 0]], [b, [5, 0, 0]], [c, [0, 0, 5]]] as const) { o.position.set(...(p as [number, number, number])); o.quaternion.identity(); o.scale.set(1, 1, 1); o.updateMatrixWorld(true); } };

Sel.set(["a", "b", "c"]);
let st = MM.begin(["a", ...MM.followersOf("a").ids]);
MM.pose(st, { move: new THREE.Vector3(1, 2, 3) });
check("move: every thing in the drag, the grabbed one too, moves by the delta", near(a.position.toArray(), [1, 2, 3]) && near(b.position.toArray(), [6, 2, 3]) && near(c.position.toArray(), [1, 2, 8]), JSON.stringify([a.position, b.position, c.position]));
check("...and each moved thing's collider is re-indexed", ["a", "b", "c"].every((x) => stub.reindexed.includes(x)), JSON.stringify(stub.reindexed));

reset();
Sel.set(["a", "rider", "b"]);
const rw0 = rider.getWorldPosition(new THREE.Vector3());
st = MM.begin(["a", ...MM.followersOf("a").ids]);
MM.pose(st, { move: new THREE.Vector3(1, 2, 3) });
const rw1 = rider.getWorldPosition(new THREE.Vector3());
check("...and a selected rider rides its carrier: its world moves by the delta once, its local is unchanged",
  near(rw1.toArray(), rw0.clone().add(new THREE.Vector3(1, 2, 3)).toArray()) && near(rider.position.toArray(), [0, 1, 0]), JSON.stringify({ rw0, rw1, local: rider.position }));

const carrier = thing("carrier", [10, 0, 0]); carrier.quaternion.setFromAxisAngle(Y, Math.PI / 2); carrier.updateMatrixWorld(true);
const kid = thing("kid", [1, 0, 0], carrier);
reset();
const kw0 = kid.getWorldPosition(new THREE.Vector3());
st = MM.begin(["a", "kid"]);
MM.pose(st, { move: new THREE.Vector3(1, 2, 3) });
const kw1 = kid.getWorldPosition(new THREE.Vector3());
check("move: a thing under a turned, unselected carrier moves by the world delta (its local position in the carrier's frame)",
  near(kw1.toArray(), kw0.clone().add(new THREE.Vector3(1, 2, 3)).toArray()), JSON.stringify({ kw0, kw1, local: kid.position }));
carrier.position.x = 20; carrier.quaternion.identity(); carrier.updateMatrixWorld(true);
MM.pose(st, { move: new THREE.Vector3(1, 2, 3) });
const kw2 = kid.getWorldPosition(new THREE.Vector3()), kwant = new THREE.Vector3(1, 0, 0).applyMatrix4(carrier.matrixWorld).add(new THREE.Vector3(1, 2, 3));
check("...and when that carrier moves and turns during the drag, the thing rides it: it doesn't snap back to its old place in the world",
  near(kw2.toArray(), kwant.toArray()), JSON.stringify({ kw2, kwant }));
gone("kid"); gone("carrier");

reset();
const R = new THREE.Quaternion().setFromAxisAngle(Y, Math.PI / 2);
st = MM.begin(["a", "b", "c"]);
MM.pose(st, { turn: R });
check("rotate, no shared centre (individual origins): each thing turns by the delta about its own origin, staying where it is",
  near(b.position.toArray(), [5, 0, 0]) && Math.abs(yaw(a) - Math.PI / 2) < 1e-6 && Math.abs(yaw(b) - Math.PI / 2) < 1e-6, JSON.stringify({ p: b.position, yaw: yaw(b) }));

{
  reset();
  const C = new THREE.Vector3(5 / 3, 0, 5 / 3);
  const centre = MM.turnAbout(["a", "b", "c"], "world", false);
  check("turnAbout: a world-axes group turn goes about the average of the things' pivot points", !!centre && near(centre.toArray(), C.toArray()), JSON.stringify(centre));
  const pv2 = thing("pv2", [5, 0, 0]); stub.bags.set("pv2", { pivot: { pos: [1, 0, 0] } });
  const withPiv = MM.turnAbout(["a", "pv2"], "world", false);
  check("…a thing's pivot comp counts, not its origin (a at 0,0,0; pv2's pivot at 6,0,0: centre 3,0,0)", !!withPiv && near(withPiv.toArray(), [3, 0, 0]), JSON.stringify(withPiv));
  stub.bags.delete("pv2"); gone("pv2");
  check("…and with individual origins on, in object axes, or for one thing, there is no shared centre: each turns about its own",
    MM.turnAbout(["a", "b", "c"], "world", true) === null && MM.turnAbout(["a", "b", "c"], "object", false) === null && MM.turnAbout(["a"], "world", false) === null);

  const orbit = (p: number[]) => new THREE.Vector3(...p).sub(C).applyQuaternion(R).add(C).toArray();
  const g = MM.begin(["a", "b", "c"], C);
  MM.pose(g, { turn: R });
  check("rotate, world axes, about the shared centre: every thing orbits it and turns by the same delta",
    near(a.position.toArray(), orbit([0, 0, 0])) && near(b.position.toArray(), orbit([5, 0, 0])) && near(c.position.toArray(), orbit([0, 0, 5])) && Math.abs(yaw(b) - Math.PI / 2) < 1e-6 && Math.abs(yaw(c) - Math.PI / 2) < 1e-6,
    JSON.stringify({ a: a.position, b: b.position, c: c.position }));
  const off = (p: THREE.Object3D, q: THREE.Object3D) => p.position.clone().sub(q.position).toArray();
  const turned = (v: number[]) => new THREE.Vector3(...v).applyQuaternion(R).toArray();
  check("…so the group keeps its shape: every offset between two of them is the start offset, turned",
    near(off(b, a), turned([5, 0, 0])) && near(off(c, a), turned([0, 0, 5])) && near(off(c, b), turned([-5, 0, 5])), JSON.stringify({ ba: off(b, a), ca: off(c, a), cb: off(c, b) }));
  stub.drags.length = 0; MM.finish(g, 0);
  const last = (id: string) => stub.drags.find((d: any[]) => d[0] === id);
  const wrote = MM.ops(g, (id: string, o: THREE.Object3D) => ({ ops: [{ id, pos: o.position.toArray(), q: o.quaternion.toArray() }] }));
  const w = (id: string) => wrote.ops.find((x: any) => x.id === id);
  check("…and others see the same: each thing's last relayed sample and its write carry the orbited pose and the turn",
    near(last("b")?.[1] ?? [NaN], orbit([5, 0, 0])) && near(last("c")?.[1] ?? [NaN], orbit([0, 0, 5])) && near(last("b")?.[3] ?? [NaN], R.toArray())
      && near(w("b")?.pos ?? [NaN], orbit([5, 0, 0])) && near(w("c")?.pos ?? [NaN], orbit([0, 0, 5])) && near(w("c")?.q ?? [NaN], R.toArray()),
    JSON.stringify({ drags: stub.drags, wrote: wrote.ops }));
  stub.drags.length = 0;

  reset();
  const lg = MM.begin(["a", "b", "c"], C);
  MM.pose(lg, { turn: R, local: true });
  check("rotate, own axes, a shared centre given: each thing still turns in place about its own axes (Godot's local space)",
    near(b.position.toArray(), [5, 0, 0]) && near(c.position.toArray(), [0, 0, 5]) && Math.abs(yaw(b) - Math.PI / 2) < 1e-6, JSON.stringify({ b: b.position, c: c.position }));
  reset();
  // resize about the shared centre: each pivot's offset from it is multiplied by the ratio, along the handles' axes
  const pv3 = thing("pv3", [5, 0, 0]); stub.bags.set("pv3", { pivot: { pos: [1, 0, 0] } });
  const [o1, o3] = [new THREE.Vector3(1, 0, 1), new THREE.Vector3(3, 0, 0)];
  const cases: [string, string, THREE.Vector3, any, number[], number[]][] = [
    ["×2: twice as far from the centre", "b", o1, { scale: new THREE.Vector3(2, 2, 2) }, [9, 0, -1], [2, 2, 2]],
    ["×2 along the handles' x, turned to world z", "c", o1, { scale: new THREE.Vector3(2, 1, 1), axes: R }, [0, 0, 9], [2, 1, 1]],
    ["×2 of a thing with a pivot at +1 x: the pivot goes from 6 to 9, its origin to 7", "pv3", o3, { scale: new THREE.Vector3(2, 2, 2) }, [7, 0, 0], [2, 2, 2]],
  ];
  const wrong = cases.filter(([, id, at, d, p, sc]) => { reset(); pv3.position.set(5, 0, 0); pv3.scale.set(1, 1, 1); pv3.updateMatrixWorld(true);
    MM.pose(MM.begin(["a", id], at), d); const o = stub.entities.get(id); return !near(o.position.toArray(), p) || !near(o.scale.toArray(), sc); }).map(([n, id]) => [n, stub.entities.get(id).position.toArray()]);
  check("scale, a shared centre given: the group grows together about it, so it keeps its shape", !wrong.length, JSON.stringify(wrong));
  stub.bags.delete("pv3"); gone("pv3");
}

{
  reset();
  const R10 = new THREE.Quaternion().setFromAxisAngle(Y, Math.PI / 18);
  b.scale.set(1, -1, 1); b.updateMatrixWorld(true);
  let m = MM.begin(["a", "b"]);
  MM.pose(m, { turn: R10 });
  check("a mirrored thing (scale 1,-1,1) turned in a group stays mirrored on Y, and its turn is the delta (no 180° folded in)",
    near(b.scale.toArray(), [1, -1, 1]) && b.quaternion.angleTo(R10) < 1e-6, JSON.stringify({ s: b.scale.toArray(), q: b.quaternion.toArray() }));
  b.quaternion.identity(); b.scale.set(1, -1, 1); b.updateMatrixWorld(true);
  m = MM.begin(["a", "b"]);
  MM.pose(m, { scale: new THREE.Vector3(2, 2, 2) });
  check("…and resized ×2 it is 2,-2,2 with its turn untouched, not mirrored on X instead",
    near(b.scale.toArray(), [2, -2, 2]) && b.quaternion.angleTo(new THREE.Quaternion()) < 1e-6, JSON.stringify({ s: b.scale.toArray(), q: b.quaternion.toArray() }));
  reset();
  a.scale.set(1, -1, 1); a.updateMatrixWorld(true);
  m = MM.begin(["a"]);
  MM.pose(m, { turn: R10 });
  check("…and the same for the grabbed thing itself, alone", near(a.scale.toArray(), [1, -1, 1]) && a.quaternion.angleTo(R10) < 1e-6, JSON.stringify({ s: a.scale.toArray(), q: a.quaternion.toArray() }));
  reset();
  m = MM.begin(["a", "b"]);
  MM.pose(m, { scale: new THREE.Vector3(1, 0, 1) });
  check("a resize through 0 on one axis leaves every thing's pose finite, at size 0 on that axis",
    [...b.position.toArray(), ...b.quaternion.toArray(), ...b.scale.toArray()].every(Number.isFinite) && near(b.scale.toArray(), [1, 0, 1]), JSON.stringify({ p: b.position, q: b.quaternion, s: b.scale }));
  reset();
}

st = MM.begin(["a", "b"]);
MM.pose(st, { scale: new THREE.Vector3(2, 2, 2) });
check("scale: each thing scales by the ratio in place", near(b.scale.toArray(), [2, 2, 2]) && near(b.position.toArray(), [5, 0, 0]), JSON.stringify({ s: b.scale, p: b.position }));
reset();

const pv = thing("pv", [5, 0, 0]); stub.bags.set("pv", { pivot: { pos: [1, 0, 0] } });
let sp = MM.begin(["a", "pv"]);
MM.pose(sp, { turn: new THREE.Quaternion().setFromAxisAngle(Y, Math.PI / 2) });
check("rotate: a thing with a pivot swings about it (pivot at +1 x: origin 5,0,0 → 6,0,1)", near(pv.position.toArray(), [6, 0, 1]), JSON.stringify(pv.position));
pv.position.set(5, 0, 0); pv.quaternion.identity(); pv.updateMatrixWorld(true); reset();
sp = MM.begin(["pv", "a"]);
MM.pose(sp, { turn: new THREE.Quaternion().setFromAxisAngle(Y, Math.PI / 2) });
check("…and so does the grabbed thing itself: the same rule leads and follows", near(pv.position.toArray(), [6, 0, 1]), JSON.stringify(pv.position));
pv.position.set(5, 0, 0); pv.quaternion.identity(); pv.updateMatrixWorld(true); reset();
sp = MM.begin(["a", "pv"]);
MM.pose(sp, { scale: new THREE.Vector3(2, 2, 2) });
check("scale: a thing with a pivot grows about it (pivot at +1 x, ×2: origin 5,0,0 → 4,0,0)", near(pv.position.toArray(), [4, 0, 0]) && near(pv.scale.toArray(), [2, 2, 2]), JSON.stringify({ p: pv.position, s: pv.scale }));
stub.bags.delete("pv"); reset();

const tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
const turn = new THREE.Quaternion().setFromAxisAngle(Y, Math.PI / 2);
pv.position.set(5, 0, 0); pv.quaternion.copy(tilt); pv.scale.set(1, 1, 1); pv.updateMatrixWorld(true);
sp = MM.begin(["a", "pv"]);
MM.pose(sp, { turn, local: true });
const want = tilt.clone().multiply(turn);
check("rotate, own axes: a thing turns about its own up by the delta", pv.quaternion.angleTo(want) < 1e-6 && near(pv.position.toArray(), [5, 0, 0]), JSON.stringify({ q: pv.quaternion.toArray(), want: want.toArray() }));
gone("pv"); reset();

st = MM.begin(["a", "b"]);
const out = MM.ops(st, (id: string) => ({ ops: [{ op: "set", id }] }));
check("ops: one write per thing, the grabbed one too, each with its start components for the expect", out.ops.map((o: any) => o.id).join() === "a,b" && !!out.base.a && !!out.base.b, JSON.stringify(out));
stub.entities.delete("b");
const lost = MM.ops(st, (id: string) => ({ ops: [{ op: "set", id }] }));
stub.entities.set("b", b);
check("ops: a thing whose object went away mid-drag is an error, so the release writes nothing", lost.errors.length === 1, JSON.stringify(lost));
const norec = MM.ops(st, () => null);
check("ops: a thing its surface finds no record for (opsFor gives null) is an error too", norec.errors.length === 2 && norec.errors[0] === MM.GONE && norec.ops.length === 0, JSON.stringify(norec));
stub.entities.delete("c");
const early = MM.begin(["a", "b", "c"]);
stub.entities.set("c", c);
MM.pose(early, { move: new THREE.Vector3(0.5, 0, 0) });
const earlyOps = early && MM.ops(early, (id: string) => ({ ops: [{ op: "set", id }] }));
check("begin: a thing gone before the drag started stays in it, so the release is an error and writes nothing",
  !!early && earlyOps.errors.length === 1 && near(c.position.toArray(), [0, 0, 5]), JSON.stringify({ items: early?.items.map((f: any) => f.id), earlyOps, c: c.position.toArray() }));
reset();

const many = Array.from({ length: 10 }, (_, i) => thing(`m${i}`, [i, 0, 10]).userData.entityId);
st = MM.begin(["a", ...many]);
stub.drags.length = 0; const perTick: number[] = []; let leadEvery = true;
for (let t = 0; t < 10; t++) { st.lastSent = performance.now() - MM.RELAY_MS; st.leadSent = -Infinity;
  const n = stub.drags.length; MM.pose(st, { move: new THREE.Vector3(0.1 * (t + 1), 0, 0) }); const sent = stub.drags.slice(n);
  leadEvery &&= sent.some((d: any[]) => d[0] === "a"); perTick.push(sent.filter((d: any[]) => d[0] !== "a").length); }
const covered = new Set(stub.drags.map((d: any[]) => d[0]).filter((id: string) => id !== "a"));
check("relay: the grabbed thing every tick, and RELAY_PER_TICK of the ten others", leadEvery && perTick.every((n) => n === MM.RELAY_PER_TICK), JSON.stringify(perTick));
check("...round-robin, so every other thing is relayed once in ten ticks", covered.size === 10, JSON.stringify([...covered]));
stub.drags.length = 0; MM.finish(st, 0);
check("end: a last sample for every thing in the drag", stub.drags.length === 11 && stub.drags[0][0] === "a" && stub.drags.every((d: any[]) => d[4]?.end), `${stub.drags.length}`);
check("G3-029 end: every last sample carries its thing's size, so a watcher of a group scale sees where it stopped", stub.drags.every((d: any[]) => Array.isArray(d[4]?.scale) && d[4].scale.length === 3), JSON.stringify(stub.drags.map((d: any[]) => d[4])));
for (const id of many) gone(id);
{ const realNow = performance.now; let clock = 0; (performance as any).now = () => clock;
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const fol = Array.from({ length: MM.MAX_GROUP - 1 }, (_, i) => thing(`cap${i}`, [i, 0, 20]).userData.entityId);
  const worst: Record<string, number> = {};
  for (const hz of [10, 16, 17, 18, 19, 20, 50, 60, 144]) {
    clock = 1000; reset();
    const cst = MM.begin(["a", ...fol]); cst.lastSent = clock; const last = new Map(fol.map((id) => [id, clock])); let gap = 0, x = 0;
    stub.drags.length = 0;
    while (clock < 21000) {
      clock += 1000 / hz + (rnd() * 2 - 1);
      const n = stub.drags.length; MM.pose(cst, { move: new THREE.Vector3((x += 0.01), 0, 0) });
      for (const d of stub.drags.slice(n)) if (last.has(d[0])) { gap = Math.max(gap, clock - last.get(d[0])!); last.set(d[0], clock); }
    }
    for (const id of fol) gap = Math.max(gap, clock - last.get(id)!);
    worst[hz] = Math.round(gap);
  }
  (performance as any).now = realNow;
  check(`the cap: ${MM.MAX_GROUP - 1} others on a jittered 10–144 Hz frame clock are each relayed within CLAIM_MS (${CLAIM_MS} ms)`,
    Object.values(worst).every((g) => g <= CLAIM_MS), JSON.stringify({ cap: MM.MAX_GROUP, worstGapMs: worst }));
  for (const id of fol) gone(id);
}

{
  const host = thing("host", [30, 0, 0]), drawnOn = thing("drawnon", [0, 1, 0], host), free = thing("free", [31, 0, 0]);
  stub.records.set("drawnon", { transform: { pos: [0, 1, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] } }); stub.records.set("free", { transform: { pos: [31, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] } });
  check("takes: a thing its record puts at the root but three draws under another thing is refused (its pose would be written in the wrong frame); one drawn at the root takes it",
    MM.takes("drawnon", "move") === false && MM.takes("free", "move") === true, JSON.stringify({ drawnOn: MM.takes("drawnon", "move"), free: MM.takes("free", "move") }));
  gone("drawnon"); gone("free"); gone("host");
}

{
  const car = thing("mcar", [3, 0, 0]); car.scale.set(-1, 1, 1); car.rotation.set(0.2, 1.1, 0.3); car.updateMatrixWorld(true);
  const kid = thing("mkid", [1, 0, 0], car); kid.rotation.set(0.3, 0.7, -0.2); kid.updateMatrixWorld(true);
  const q = MM.axesTurn(kid), cols = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  kid.matrixWorld.extractBasis(cols[0], cols[1], cols[2]);
  const ax = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)].map((v) => v.applyQuaternion(q));
  const lined = cols.map((c, i) => Math.abs(c.normalize().dot(ax[i])));
  check("axesTurn: the handles of a thing on a mirrored, turned carrier lie along the thing's own axes (each within 1e-6 of parallel)",
    lined.every((d) => Math.abs(d - 1) < 1e-6), JSON.stringify(lined));
  const st2 = MM.begin(["mkid"]), q0 = MM.axesTurn(kid), dL = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.3);
  const M0 = new THREE.Matrix4().extractRotation(kid.matrixWorld);
  MM.pose(st2, { turn: MM.localTurn(dL, q0.flipped), local: true }); kid.updateMatrixWorld(true);
  const M1 = new THREE.Matrix4().extractRotation(kid.matrixWorld), got = M1.multiply(M0.clone().invert());
  const want = new THREE.Matrix4().makeRotationFromQuaternion(q0.clone().multiply(dL).multiply(q0.clone().invert()));
  check("…and a turn of those handles in object axes turns the thing the same way in the world, not backwards (a mirrored carrier)",
    got.elements.every((v, i) => Math.abs(v - want.elements[i]) < 1e-6), JSON.stringify({ got: got.elements.map((v) => +v.toFixed(3)), want: want.elements.map((v) => +v.toFixed(3)) }));
  car.scale.set(1, 3, 1); car.updateMatrixWorld(true);
  const qs = MM.axesTurn(kid);
  check("axesTurn: under a stretched carrier (scale 1,3,1) the handles' turn is still a unit quaternion", Math.abs(qs.length() - 1) < 1e-9, qs.length());
  kid.quaternion.identity(); kid.updateMatrixWorld(true);
  const sw = MM.begin(["mkid"]);
  MM.pose(sw, { turn: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 4) });
  check("pose: a world-axes turn of a thing on a stretched carrier (scale 1,3,1) leaves it a unit quaternion", Math.abs(kid.quaternion.length() - 1) < 1e-9, kid.quaternion.length());
  gone("mkid"); gone("mcar");
}
{
  reset(); Sel.set(["a", "b"]);
  const m = MM.begin(["a", "b"]);
  const before = MM.reparented(m);
  stub.records.set("b", { parent: { to: "a" } });
  check("reparented: a thing in the drag put on another carrier in the log since the drag began is seen", before === false && MM.reparented(m) === true, JSON.stringify({ before, after: MM.reparented(m) }));
  stub.records.set("b", {});
}

{
  reset(); const m = MM.begin(["a", "b"]);
  stub.held.set("a", 2); stub.held.set("b", 1); stub.drags.length = 0; stub.putBacks.length = 0;
  MM.finish(m, 1, true);
  const ends = stub.drags.filter((d: any[]) => d[4]?.end).map((d: any[]) => d[0]).sort().join();
  check("finish: a release that writes nothing puts back what its generation holds, and still ends the claim of a thing a newer edit took (one end sample each)",
    stub.putBacks.join() === "b" && ends === "a,b", JSON.stringify({ putBacks: stub.putBacks, ends }));
  stub.held.clear(); stub.drags.length = 0;
}

{
  const at = new THREE.Vector3(0, 1, 0), V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const rayTo = (from: THREE.Vector3, to: THREE.Vector3) => new THREE.Ray(from.clone(), to.clone().sub(from).normalize());
  const eye = V(0, 6, -6);
  check("planeGrab: a press whose ray points up from above the thing's plane takes no hold (nothing moves until a ray meets the plane)",
    MM.planeGrab(new THREE.Ray(V(0, 5, 0), V(0, 1, 0)), at) === null);
  const hold = MM.planeGrab(rayTo(eye, V(3, 1, 0)), at);
  const m0 = hold && MM.planeMove(rayTo(eye, V(3, 1, 0)), hold, at), m1 = hold && MM.planeMove(rayTo(eye, V(8, 1, 2)), hold, at);
  check("planeGrab: a ray meeting the plane within reach takes hold there, moving nothing; the next ray moves the thing by exactly the hit's move, level",
    !!hold && !!m0 && m0.length() < 1e-9 && !!m1 && near(m1.toArray(), [5, 0, 2]), JSON.stringify({ m0, m1 }));
  check("planeGrab: a ray meeting the plane beyond reach (40 m out) takes no hold", MM.planeGrab(rayTo(eye, V(40, 1, 0)), at) === null);
  const far = hold && MM.planeMove(rayTo(eye, V(200, 1, 0)), hold, at);
  check("planeMove: a drag run out toward the horizon (a hit 200 m out) carries the lot at most GROUP_REACH, level",
    !!far && Math.abs(far.length() - MM.GROUP_REACH) < 1e-9 && far.y === 0, JSON.stringify(far));
  const press = V(28, 1, 0);
  check("planeGrab: a press on a large thing's far end (28 m from its origin) takes hold at the press: reach is measured from the press point",
    !!MM.planeGrab(rayTo(V(28, 6, -6), V(28.5, 1, 0)), at, press), JSON.stringify(MM.planeGrab(rayTo(V(28, 6, -6), V(28.5, 1, 0)), at, press)));
  check("planeGrab: a grazing press whose ray meets the plane 100 m beyond the press point takes no hold",
    MM.planeGrab(rayTo(V(0, 1.5, 0), V(100, 1, 0)), at, V(0.2, 1.4, 0)) === null);
}

Sel.set(["a", "b"]);
stub.records.set("b", { parent: { to: "car" } }); stub.records.set("car", { parent: { to: "a" } });
check("touches: a thing's own id or any carrier its record names, up the log's chain", MM.touches(["b"], "b") && MM.touches(["b"], "car") && MM.touches(["b"], "a") && !MM.touches(["b"], "c"));
stub.records.set("b", {}); stub.records.delete("car");

{ // #454 meets #352: a selection that holds an object and one of its own parts moves the object once, its part riding it
  const { rootOf, ROOT } = await import("../../shared/protocol/objects.js");
  const rec = (k: string) => stub.records.get(k);
  const obj = thing("obj", [10, 0, 0]), part = thing("part", [0, 1, 0], obj), other = thing("other", [20, 0, 0]);
  stub.records.set("obj", { [ROOT]: {} });
  check("object root: the part's object is the root (objects.js rootOf), so the rows below are about an object and its part", rootOf(rec, "part") === "obj" && rootOf(rec, "obj") === "obj");
  for (const sel of [["part", "obj", "other"], ["obj", "part", "other"]]) {
    Sel.set(sel);
    const lead = MM.leadOf("part", "move", ok), fol = MM.followersOf(lead, ok);
    const pw0 = part.getWorldPosition(new THREE.Vector3()), ow0 = obj.getWorldPosition(new THREE.Vector3()), xw0 = other.getWorldPosition(new THREE.Vector3());
    const m = MM.begin([lead, ...fol.ids]);
    MM.pose(m, { move: new THREE.Vector3(1, 0, 2) });
    const dp = part.getWorldPosition(new THREE.Vector3()).sub(pw0), dob = obj.getWorldPosition(new THREE.Vector3()).sub(ow0), dx = other.getWorldPosition(new THREE.Vector3()).sub(xw0);
    check(`object root (${sel.join()}), the part grabbed: the object leads, the part rides it and moves by the delta ONCE, not twice; the other thing follows`,
      lead === "obj" && fol.ids.join() === "other" && near(dp.toArray(), [1, 0, 2]) && near(dob.toArray(), [1, 0, 2]) && near(dx.toArray(), [1, 0, 2]) && near(part.position.toArray(), [0, 1, 0]),
      JSON.stringify({ lead, fol, dp: dp.toArray(), dob: dob.toArray(), local: part.position.toArray() }));
    obj.position.set(10, 0, 0); other.position.set(20, 0, 0); part.position.set(0, 1, 0); scene.updateMatrixWorld(true);
  }
  const objOf = (k: string) => rootOf(rec, k);
  const p1 = MM.pressOf("part", ["obj", "other"], "obj", objOf), p2 = MM.pressOf("part", ["other", "obj"], "other", objOf);
  check("pressOf: a press on a part of a selected object in a multi-selection keeps the group and takes the object, whichever member is first",
    p1.id === "obj" && p1.many && p2.id === "obj" && p2.many, JSON.stringify({ p1, p2 }));
  const p3 = MM.pressOf("part", ["part", "obj", "other"], "part", objOf);
  check("…and a part selected in its own right is the pressed thing (leadOf then lifts the drag to its object)", p3.id === "part" && p3.many, JSON.stringify(p3));
  const p4 = MM.pressOf("part", [], undefined, objOf), p5 = MM.pressOf("part", ["obj"], "obj", objOf), p6 = MM.pressOf("part", ["a", "b"], "a", objOf);
  check("…and outside a group, #454's clickPick: the object first, then (its object picked) the part; a group the press misses is let go",
    p4.id === "obj" && !p4.many && p5.id === "part" && !p5.many && p6.id === "obj" && !p6.many, JSON.stringify({ p4, p5, p6 }));
  gone("part"); gone("obj"); gone("other");
}

done();
