// gate: needs=EIDOVERSE_DIR
// The asset library's avatars through body_state. The owned-server test has self-contained rigs;
// this exercises the real installed avatars without touching a running world.
// EIDOVERSE_DIR=/path/to/eidoverse-video bun test/mcpl/body-state-rigs-test.ts
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { BodyStateReader } from "../../mcpl/body-state.ts";
import { suite } from "../gate/suite.ts";
const S = suite("body-state-rigs");
const library = process.env.EIDOVERSE_DIR;
if (!library) throw new Error("set EIDOVERSE_DIR to the avatar library");
const dir = join(library, "eidoverse/assets/vrms");
const paths = readdirSync(dir).filter(n => n.endsWith(".vrm") && !n.endsWith(".ktx2.vrm")).sort();
S.check("R0 The asset library holds avatars for body_state to read.", paths.length > 0, dir);
const files = new Map(paths.map(n => ["/library/" + n, readFileSync(join(dir, n))]));
const clipBytes = readFileSync(join(process.env.EIDOVERSE_ANIMATION_DIR ?? join(library, "eidoverse/assets/animations"), "idle.vrma"));
files.set("/library/__corpus/idle.vrma", clipBytes);
const manifest = paths.map(name => {
  const bytes = files.get("/library/" + name)!;
  return { name, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
});
const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(req) {
  if (new URL(req.url).pathname === "/animations") return Response.json([{ name: "idle", path: "__corpus/idle.vrma" }]);
  const path = files.get(decodeURIComponent(new URL(req.url).pathname));
  return path ? new Response(path) : new Response("missing", { status: 404 });
} });
const ASKED = ["hand_l", "hand_r", "chest_front"];
const PAD = 0.25;
const vec3 = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
let passed = 0;
try {
  const reader = new BodyStateReader(`http://127.0.0.1:${server.port}`);
  for (const path of paths) {
    const o: any = { who: path, avatar: path, generation: 1, self: true, source: "authored", connected: true,
      pose: { p: [3, 2, -4], yaw: .7, clip: "idle", speed: 0,
        pose: { leftUpperArm: [0, 0, Math.sin(.15), Math.cos(.15)], rightLowerArm: [0, Math.sin(.2), 0, Math.cos(.2)] } } };
    const result = await reader.read(path, "all", ASKED, () => ({ ...o, receivedAt: Date.now() }));
    const failsBefore = S.fail;
    const joints = Object.values(result.joints ?? {}) as any[], contacts = result.contacts ?? {};
    S.check(`R1 ${path}: body_state reads this avatar's head and gives a finite position for every joint.`, result.ok && !!result.joints?.head && joints.every((j) => j.position.every(Number.isFinite)), result.geometry);
    const lo = [0, 1, 2].map((i) => Math.min(...joints.map((j) => j.position[i])) - PAD), hi = [0, 1, 2].map((i) => Math.max(...joints.map((j) => j.position[i])) + PAD);
    const onBody = (c: any) => c.quality === "anatomical_estimate" && vec3(c.position) && vec3(c.normal) && Math.abs(Math.hypot(...c.normal) - 1) < 1e-6
      && c.position.every((x: number, i: number) => x >= lo[i] && x <= hi[i]);
    S.check(`R2 ${path}: body_state places every contact we asked for on this avatar's body, as a 3D point with a unit 3D normal.`,
      ASKED.every((k) => contacts[k]) && Object.values(contacts).every(onBody),
      Object.entries(contacts).filter(([, c]) => !onBody(c)).map(([k, c]: [string, any]) => ({ k, position: c.position, normal: c.normal, lo, hi })));
    if (S.fail === failsBefore) passed++;
  }
} finally { server.stop(true); }
if (process.env.BODY_STATE_MANIFEST_OUT) writeFileSync(process.env.BODY_STATE_MANIFEST_OUT, JSON.stringify({ passed, fixtures: manifest,
  animation: { name: "idle.vrma", bytes: clipBytes.length, sha256: createHash("sha256").update(clipBytes).digest("hex") } }, null, 2) + "\n");
S.done();
