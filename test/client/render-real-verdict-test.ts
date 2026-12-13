// bun test/client/render-real-verdict-test.ts — render-real's verdicts (render-real-verdict.ts) on synthetic evidence
import { pixelVerdict, liveVerdict, unseen } from "./render-real-verdict.ts";
import { suite } from "../gate/suite.ts";
const { check, done } = suite("render-real-verdict");
const FLOOR = [205, 210, 214], K = [8, 8, 9], W = true;
check("RV1 With a working graphics device and a readable floor, a failing check fails and a holding check passes.",
  pixelVerdict(false, { windows: W, gpuGone: false, fallback: false, ref: FLOOR }) === "fail" && pixelVerdict(true, { windows: W, gpuGone: false, fallback: false, ref: FLOOR }) === "pass");
check("RV2 A real graphics adapter that draws a black floor still fails the check.",
  pixelVerdict(false, { windows: W, gpuGone: false, fallback: false, ref: K }) === "fail" && pixelVerdict(false, { windows: W, gpuGone: false, fallback: null, ref: K }) === "fail");
check("RV3 If a software adapter draws the floor normally, the check runs as usual.", pixelVerdict(false, { windows: W, gpuGone: false, fallback: true, ref: FLOOR }) === "fail");
check("RV4 A software adapter that draws an almost black floor counts as not observable, and never as a pass.",
  pixelVerdict(true, { windows: W, gpuGone: false, fallback: true, ref: K }) === "n/a" && pixelVerdict(false, { windows: W, gpuGone: false, fallback: true, ref: K }) === "n/a");
check("RV5 A lost graphics device gives \"not observable\" for picture checks, and says why.", pixelVerdict(true, { windows: W, gpuGone: true, fallback: false, ref: FLOOR }) === "n/a"
  && unseen({ windows: W, gpuGone: true, fallback: false, ref: null }) === "the page lost its graphics device");
check("RV6 A working graphics device without a picture still fails the check.", pixelVerdict(false, { windows: W, gpuGone: false, fallback: false, ref: null }) === "fail");
check("RV7 The shader counters give \"not observable\" after the device is lost, and are checked while it works.",
  liveVerdict(true, true, W) === "n/a" && liveVerdict(false, false, W) === "fail" && liveVerdict(true, false, W) === "pass");
check("RV8 On Linux and macOS, losing the graphics device is a failure, never a skipped check.",
  pixelVerdict(true, { windows: false, gpuGone: true, fallback: false, ref: FLOOR }) === "fail" && pixelVerdict(true, { windows: false, gpuGone: false, fallback: true, ref: K }) === "pass"
  && liveVerdict(true, true, false) === "fail" && unseen({ windows: false, gpuGone: true, fallback: true, ref: K }) === null);
done();
