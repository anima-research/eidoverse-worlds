// snap-retry — a renderer's snapshot (client/lib/render/net_capture.js capture): until the page has sent one varied
// frame, a snap that has to settle draws the frame once ahead (warmFrame), so a renderer that draws on
// demand does not send its first-ever frame, and after that it does not (a whole extra draw per snap); and a frame that comes out one flat colour is drawn again, BLANK_RETRIES times BLANK_RETRY_MS apart, before
// it is sent as it is. The shipped capture() runs with the browser boundary stubbed: capture.js (each shot logged, its
// uniformity scripted), core.js's camera, the remotes map, fp_view.js and world.js; the settle clock is a fake one.
//
//   bun test/client/snap-retry-test.ts
import { fileURLToPath } from "node:url";
import { mock } from "bun:test";
import * as THREE from "../../client/node_modules/three/build/three.module.js";
import { suite } from "../gate/suite.ts";
const { check, done } = suite("snap-retry");
const lib = (p: string) => fileURLToPath(new URL(`../../client/lib/${p}`, import.meta.url));

const log: string[] = [];
let uniform: boolean[] = [], flat = false;
const shot = (what: string) => { flat = uniform.shift() ?? false; log.push(what, flat ? "flat" : "varied"); return `frame${log.length}`; };
const root = { position: new THREE.Vector3(3, 0.5, -7), rotation: { y: 0.7 }, visible: true };
const remote = { avatar: { root, headWorldPosition: (o: THREE.Vector3) => o.set(3, 2, -7), visualBounds: () => null } };
mock.module(lib("core.js"), () => ({ THREE, camera: { position: new THREE.Vector3(), lookAt() {}, updateMatrixWorld() {}, fov: 55 } }));
mock.module(lib("player/remotes.js"), () => ({ remotes: new Map([["t", remote]]) }));
mock.module(lib("avatar/fp_view.js"), () => ({ composeFirstPerson: () => shot("shot") }));
mock.module(lib("world.js"), () => ({ entities: new Map() }));
mock.module(lib("render/capture.js"), () => ({
  warmFrame: () => { log.push("warm"); },
  captureFrame: () => shot("shot"),
  captureFrom: () => shot("shot"),
  lastFrameUniform: () => flat,
}));
const N: any = await import("../../client/lib/render/net_capture.js");
const waited: number[] = [];
let now = 0;
N.settleClock.now = () => now;
N.settleClock.pause = async (ms: number) => { waited.push(ms); now += ms; };
const run = async (msg: Record<string, unknown>, flats: boolean[], ready = () => ({ ready: true, body: true })) => {
  log.length = 0; waited.length = 0; uniform = [...flats];
  N.setSnapReadiness(async () => ready());
  return N.capture({ follow: "t", view: "third", ...msg });
};

{
  const r = await run({}, [false]);
  check("a snap that must settle (the camera moved) draws a warm frame first", log[0] === "warm", log);
  check("...then shoots once and sends it", log.filter((e) => e.startsWith("shot")).length === 1 && log[1] === "shot" && !!r.dataUrl, { log, r });
}
{
  const r = await run({}, [false]);
  check("a second snap from the same place, ready, does not warm again", !log.some((e) => e.startsWith("warm")) && !!r.dataUrl, log);
}
{
  root.position.x += 5;
  const r = await run({}, [false]);
  check("once a varied frame has been sent, a snap whose camera moves settles without a warm frame",
    !log.some((e) => e.startsWith("warm")) && log.filter((e) => e.startsWith("shot")).length === 1 && !!r.dataUrl, log);
}
{
  await run({ view: "selfie" }, [true, true, false]);
  const shots = log.filter((e) => e.startsWith("shot")).length;
  const pauses = waited.filter((ms) => ms === N.BLANK_RETRY_MS).length;
  check("a flat frame is shot again until one is not: two flat, one varied, three shots", shots === 3 && log.at(-1) === "varied", log);
  check(`...with a ${N.BLANK_RETRY_MS} ms pause before each retry`, pauses === 2, waited);
}
{
  const r = await run({ view: "third" }, [true, true, true, true, true, true]);
  const shots = log.filter((e) => e.startsWith("shot")).length;
  check(`a view that stays flat is shot 1 + ${N.BLANK_RETRIES} times, then sent as it is`, shots === 1 + N.BLANK_RETRIES && !!r.dataUrl && !r.error, { log, r });
}
{
  const r = await run({}, [false]);
  check("a varied first frame is sent with no retry and no pause", log.filter((e) => e.startsWith("shot")).length === 1 && waited.length === 0, { log, waited });
  void r;
}
done();
