// frame-draw — the frame loop's world draw (client/lib/render/frame-draw.js, as main.js registers it): a renderer
// session skips the per-frame draw and draws only inside a snapshot (render/capture.js captureFrame).
//
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/frame-draw-test.ts
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { suite } from "../gate/suite.ts";
import { frameDraw } from "../../client/lib/render/frame-draw.js";
const { check, done } = suite("frame-draw");
const src = (f: string) => readFileSync(fileURLToPath(new URL(f, import.meta.url)), "utf8");

{
  let n = 0; const draw = () => { n++; };
  const viewer = frameDraw({}, draw); for (let i = 0; i < 5; i++) viewer();
  check("a session that is not a renderer draws every frame", n === 5, n);
}
{
  let n = 0; const draw = () => { n++; };
  const renderer = frameDraw({ renderer: true }, draw); for (let i = 0; i < 5; i++) renderer();
  check("a renderer session draws nothing in its frame loop", n === 0, n);
}
{
  let n = 0; const config: any = { renderer: false };
  const sys = frameDraw(config, () => { n++; }); sys(); config.renderer = true; sys();
  check("the setting is read when the frame runs, not when the system is made", n === 1, n);
}
{
  const main = src("../../client/main.js");
  check("main.js registers the render system through frameDraw(CONFIG, renderWorld)",
    /registerSystem\('render', frameDraw\(CONFIG, renderWorld\)\)/.test(main));
  check("...and no longer registers renderWorld directly", !/registerSystem\('render', renderWorld\)/.test(main));
  check("a renderer session pins full detail without saving it, so snapshot detail does not follow frame-loop fps",
    /if \(CONFIG\.renderer\) setFullDetail\(true, \{ persist: false \}\);/.test(main));
  const bench = src("../../bench/draw-world-measure.ts");
  check("the draw bench (a renderer page) draws while it waits for batches", /renderWorld\(\);\s*\n?\s*return/.test(bench));
  const capture = src("../../client/lib/render/capture.js");
  const body = capture.slice(capture.indexOf("export function captureFrame"), capture.indexOf("export function captureFrame") + 2000);
  check("captureFrame still renders the frame it sends (renderWorld inside it)", body.includes("renderWorld("));
}
done();
