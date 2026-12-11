// frame-draw — the frame loop's world draw (client/lib/render/frame-draw.js) and the snapshot draw (render/capture.js):
// a session that draws on demand (CONFIG.drawOnDemand, which ?renderer sets) skips the per-frame draw, and a snapshot
// draws exactly once, before its readback. capture.js runs for real over test/stubs/frame-draw-stub.mjs, which logs
// each draw and readback; CONFIG is read from the real base.js under each query string.
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/frame-draw-test.ts
import { plugin, spawnSync } from "bun";
import { fileURLToPath } from "node:url";
import { stubResolve } from "../harness/stub.ts";
import { suite } from "../gate/suite.ts";
const STUB = fileURLToPath(new URL("../stubs/frame-draw-stub.mjs", import.meta.url));
plugin({ name: "frame-draw-stub", setup(b) {
  stubResolve(b, /^\.\.\/core\.js$/, () => ({ path: STUB }));
  stubResolve(b, /^\.\/render\.js$/, () => ({ path: STUB }));
} });
const { check, done } = suite("frame-draw");
const stub: any = await import(STUB);
const { frameDraw } = await import("../../client/lib/render/frame-draw.js");
const { captureFrame, captureFrom, warmFrame, frameIsUniform } = await import("../../client/lib/render/capture.js");
const draws = () => stub.log.filter((e: string) => e === "draw").length;
const reset = () => { stub.log.length = 0; delete (globalThis as any).__gpuLost; };

{
  let n = 0; const sys = frameDraw({ drawOnDemand: false }, () => { n++; }); for (let i = 0; i < 5; i++) sys();
  check("a session that does not draw on demand draws every frame", n === 5, n);
}
{
  let n = 0; const sys = frameDraw({ drawOnDemand: true, renderer: false }, () => { n++; }); for (let i = 0; i < 5; i++) sys();
  check("a session that draws on demand draws nothing in its frame loop", n === 0, n);
  let m = 0; const asRenderer = frameDraw({ renderer: true }, () => { m++; }); asRenderer();
  check("...and it is the drawOnDemand flag that decides, not renderer itself", m === 1, m);
}
{
  let n = 0; const config: any = { drawOnDemand: false };
  const sys = frameDraw(config, () => { n++; }); sys(); config.drawOnDemand = true; sys();
  check("the flag is read when the frame runs, not when the system is made", n === 1, n);
}
{
  reset();
  const sys = frameDraw({ drawOnDemand: true }, stub.renderWorld);
  for (let i = 0; i < 10; i++) sys();
  const url = captureFrame();
  for (let i = 0; i < 10; i++) sys();
  check("ten frames, a snapshot, ten more frames on demand: one draw, the snapshot's", draws() === 1, stub.log);
  check("...and the snapshot reads back after it draws, and returns that frame", stub.log.join() === "draw,readback" && url === stub.state.png, stub.log);
}
{
  reset();
  captureFrom({ x: 1, y: 2, z: 3 }, { x: 4, y: 5, z: 6 });
  check("a posed snapshot (captureFrom) aims the camera, then draws once and reads back", stub.log.join() === "look 4,5,6,draw,readback", stub.log);
}
{
  reset(); (globalThis as any).__gpuLost = { fired: true };
  let err = ""; try { captureFrame(); } catch (e) { err = String(e); }
  check("after a GPU loss a snapshot refuses, without drawing or reading back", /GPU lost/.test(err) && stub.log.length === 0, { err, log: stub.log });
}
{
  reset(); const was = stub.state.png; stub.state.png = "data:,";
  let err = ""; try { captureFrame(); } catch (e) { err = String(e); }
  stub.state.png = was;
  check("a blank readback is refused, not sent", /empty frame readback/.test(err) && draws() === 1, { err, log: stub.log });
}
{
  reset();
  warmFrame();
  check("warmFrame draws once and reads nothing back", stub.log.join() === "draw", stub.log);
  reset(); (globalThis as any).__gpuLost = { fired: true };
  warmFrame();
  check("...and after a GPU loss it draws nothing", stub.log.length === 0, stub.log);
}
{
  const flat = (rgba: number[]) => Array.from({ length: 64 }, () => rgba).flat();
  const into = (data: number[]) => ({ getContext: () => ({ clearRect() {}, drawImage() {}, getImageData: () => ({ data: Uint8ClampedArray.from(data) }) }) });
  const off = flat([250, 250, 250, 255]); off[4 * 37 + 1] = 120;
  const alpha = flat([0, 0, 0, 0]); alpha[4 * 5 + 3] = 255;
  const noise = flat([200, 200, 200, 255]); noise[4 * 9] = 202;
  check("a flat frame is uniform (frameIsUniform, over an 8x8 sample)", frameIsUniform({}, into(flat([250, 250, 250, 255]))) === true);
  check("...one sample off the colour is not, nor is a difference in alpha alone",
    frameIsUniform({}, into(off)) === false && frameIsUniform({}, into(alpha)) === false);
  check("...and samples within 3 levels of the first still count as uniform", frameIsUniform({}, into(noise)) === true);
}
{
  const BASE = fileURLToPath(new URL("../../client/lib/base.js", import.meta.url));
  const configAt = (search: string) => {
    const code = `globalThis.location = { search: ${JSON.stringify(search)}, hostname: "example.test" };
      const { CONFIG } = await import(${JSON.stringify(BASE)}); console.log(JSON.stringify({ d: CONFIG.drawOnDemand, r: CONFIG.renderer }));`;
    const r = spawnSync([process.execPath, "-e", code], { stdout: "pipe", stderr: "pipe" });
    try { return JSON.parse(r.stdout.toString().trim().split("\n").pop()!); } catch { return { error: r.stderr.toString().slice(0, 300) }; }
  };
  const renderer = configAt("?world=w&renderer"), person = configAt("?world=w"), spectator = configAt("?world=w&spectate");
  check("?renderer turns drawOnDemand on (base.js CONFIG)", renderer.d === true, renderer);
  check("...a person's page and a spectator's keep drawing every frame", person.d === false && spectator.d === false, { person, spectator });
}
done();
