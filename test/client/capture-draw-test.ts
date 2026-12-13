// capture-draw — the snapshot draw (client/lib/render/capture.js): a capture draws once, inside the sync gate's
// one-shot scope (so no shader link is deferred and no object skipped from the frame sent), then reads back; and
// prepareCapture compiles what a capture would draw, one compile at a time. capture.js runs for real over
// test/stubs/capture-draw-stub.mjs, which logs each draw, readback and compile.
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/capture-draw-test.ts
import { plugin } from "bun";
import { fileURLToPath } from "node:url";
import { stubResolve } from "../harness/stub.ts";
import { suite } from "../gate/suite.ts";
const STUB = fileURLToPath(new URL("../stubs/capture-draw-stub.mjs", import.meta.url));
plugin({ name: "capture-draw-stub", setup(b) {
  stubResolve(b, /^\.\.\/core\.js$/, () => ({ path: STUB }));
  stubResolve(b, /^\.\/render\.js$/, () => ({ path: STUB }));
} });
const { check, done } = suite("capture-draw");
const stub: any = await import(STUB);
const { captureFrame, captureFrom, prepareCapture } = await import("../../client/lib/render/capture.js");
const G = globalThis as any;
const gate = { scopes: 0, oneShot(draw: () => unknown) { this.scopes++; G.__inOneShot = true; try { return draw(); } finally { G.__inOneShot = false; } } };
const reset = (withGate = true) => { stub.log.length = 0; delete G.__gpuLost; if (withGate) G.__syncGate = gate; else delete G.__syncGate; gate.scopes = 0; };

{
  reset();
  const url = captureFrame();
  check("a snapshot draws once inside the sync gate's one-shot scope, then reads back that frame",
    stub.log.join() === "draw one-shot,readback" && gate.scopes === 1 && url === stub.state.png, stub.log);
}
{
  reset(false);
  captureFrame();
  check("...and with no sync gate (WebGPU) it draws once all the same", stub.log.join() === "draw,readback", stub.log);
}
{
  reset();
  captureFrom({ x: 1, y: 2, z: 3 }, { x: 4, y: 5, z: 6 });
  check("a posed snapshot (captureFrom) aims the camera, then draws once in the scope and reads back", stub.log.join() === "look 4,5,6,draw one-shot,readback", stub.log);
}
{
  reset(); G.__gpuLost = { fired: true };
  let err = ""; try { captureFrame(); } catch (e) { err = String(e); }
  check("after a GPU loss a snapshot refuses, without drawing or reading back", /GPU lost/.test(err) && stub.log.length === 0, { err, log: stub.log });
}
{
  reset(); const was = stub.state.png; stub.state.png = "data:,";
  let err = ""; try { captureFrame(); } catch (e) { err = String(e); }
  stub.state.png = was;
  check("a blank readback is refused, not sent", /empty frame readback/.test(err) && stub.log.join() === "draw one-shot,readback", { err, log: stub.log });
}
{
  reset();
  let release!: () => void; stub.state.compile = new Promise<void>((r) => { release = r; });
  const a = prepareCapture(), b = prepareCapture();
  await Promise.resolve(); await Promise.resolve();
  check("prepareCapture compiles the scene through the camera, once while a compile runs", stub.log.join() === "compile scene,camera" && a === b, stub.log);
  let settled = false; a.then(() => { settled = true; });
  for (let i = 0; i < 20; i++) await Promise.resolve();   // flush: had it settled, it would have by now
  check("...and resolves only when the compile does", !settled, stub.log);
  release(); await a;
  stub.state.compile = Promise.reject(new Error("link failed"));
  let threw = false; try { await prepareCapture(); } catch { threw = true; }
  check("...then a new call compiles again, and a failed compile resolves (the draw links what is left)",
    !threw && stub.log.filter((e: string) => e.startsWith("compile")).length === 2, stub.log);
  stub.state.compile = null;
}
done();
