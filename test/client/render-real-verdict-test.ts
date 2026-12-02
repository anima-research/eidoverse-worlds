// bun test/client/render-real-verdict-test.ts — render-real's verdicts (render-real-verdict.ts) on synthetic evidence
import { pixelVerdict, liveVerdict, unseen } from "./render-real-verdict.ts";
import { suite } from "../gate/suite.ts";
const { check, done } = suite("render-real-verdict");
const FLOOR = [205, 210, 214], K = [8, 8, 9];
check("RV1 a live GPU with a readable reference asserts: a failing row fails, a holding row passes",
  pixelVerdict(false, { gpuGone: false, fallback: false, ref: FLOOR }) === "fail" && pixelVerdict(true, { gpuGone: false, fallback: false, ref: FLOOR }) === "pass");
check("RV2 a live non-fallback adapter that draws the lit reference black still asserts (a black frame there is a fault)",
  pixelVerdict(false, { gpuGone: false, fallback: false, ref: K }) === "fail" && pixelVerdict(false, { gpuGone: false, fallback: null, ref: K }) === "fail");
check("RV3 a fallback adapter with a readable reference still asserts", pixelVerdict(false, { gpuGone: false, fallback: true, ref: FLOOR }) === "fail");
check("RV4 a fallback adapter whose lit reference is near-black is not observable, never a pass",
  pixelVerdict(true, { gpuGone: false, fallback: true, ref: K }) === "n/a" && pixelVerdict(false, { gpuGone: false, fallback: true, ref: K }) === "n/a");
check("RV5 a gone GPU is not observable for pixels, and names itself", pixelVerdict(true, { gpuGone: true, fallback: false, ref: FLOOR }) === "n/a"
  && unseen({ gpuGone: true, fallback: false, ref: null }) === "the page's GPU is gone");
check("RV6 a live GPU with no frame at all still asserts (no picture is a failure, not n/a)", pixelVerdict(false, { gpuGone: false, fallback: false, ref: null }) === "fail");
check("RV7 the device's counters: n/a once it is gone, never a pass; on a live device they assert",
  liveVerdict(true, true) === "n/a" && liveVerdict(false, false) === "fail" && liveVerdict(true, false) === "pass");
done();
