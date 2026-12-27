// gate: lane=core
// The heading law's trig, pinned as data (PROTOCOL §9.1; the house's view, #260 10-20: a law that must be exact is a vector
// file, not a pointer at code). spec/conformance/trig.json holds inputs and the exact float64 bits of sin, cos and atan2
// that every reader must produce; the reference (shared/sim-math.js) must reproduce them. --write regenerates from it.
// The file names its law's version (LAW): a change meant to alter the outputs is a new version, so --write refuses to change
// a pinned output under the version already in the file (bump LAW), and TRV holds the same against git (pin-history.ts).
//   bun test/protocol/trig-check.ts [--write]
import fs from "node:fs";
import { sinT, cosT, atan2T, SIMMATH_ID } from "../../shared/sim-math.js";
import * as PH from "../harness/pin-history.ts";
import { fileURLToPath } from "node:url";
import { suite } from "../gate/suite.ts";
import { request, worldOf } from "../../shared/protocol/authority.js";
import { ENGINES } from "../../shared/protocol/sim-layer.js";
import { setPersonTag, getPersonTags, getPersonTeam, matchesAnyTagPattern, matchesWho } from "../../shared/tags.js";
import { TriggerEngine, resolveTriggerFollow, triggerZoneOf } from "../../shared/trigger.js";
export const LAW = "heading-trig@1";
const DATA = ["sin", "cos", "atan2"] as const;
const FILE = new URL("../../spec/conformance/trig.json", import.meta.url);
const bits = (x: number) => { const b = new DataView(new ArrayBuffer(8)); b.setFloat64(0, x); return b.getBigUint64(0).toString(16).padStart(16, "0"); };
const angles = [0, 1e-9, 0.1, 0.5, 1, Math.PI / 6, Math.PI / 4, Math.PI / 3, Math.PI / 2, 2, 3, Math.PI, 4, 5, 2 * Math.PI, 7, -0.3, -1.7, -Math.PI, 100, -100, 12345.678];
const pairs: [number, number][] = [[0, 1], [1, 0], [1, 1], [-1, 1], [1, -1], [-1, -1], [0, -1], [-0, -1], [3, 4], [-4, 3], [1e-9, 1], [0.6, -0.8], [2.5, 0.25]];
/** What a second reader must do with these bits (generated from the kernel, so it can't drift from it: TRC). */
const CONTRACT = `These are the outputs of the reference kernel ${SIMMATH_ID} (shared/sim-math.js: two-word Cody-Waite argument reduction, then fixed-order polynomials, built only from IEEE-754-exact operations), NOT the host libm's sin, cos and atan2, and not correctly rounded (about 1-3 ulp for |x| up to about 1e6 rad; past that the two-word reduction loses accuracy, though the bits are still the kernel's). By design sin(pi/6) here is ${bits(sinT(Math.PI / 6))}, not 0.5 (3fe0000000000000): identical on every engine matters, perfect does not. A second implementation must reproduce these exact bits for every input: port the kernel (its coefficients, reduction words and evaluation order are its version); this table is how a port is checked, not a substitute (it holds samples only), and a libm call will not match.`;
const now = { sin: angles.map((a) => [bits(a), bits(sinT(a))]), cos: angles.map((a) => [bits(a), bits(cosT(a))]), atan2: pairs.map(([y, x]) => [bits(y), bits(x), bits(atan2T(y, x))]) };
if (process.argv.includes("--write")) {
  const had = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, "utf8")) : null;
  const moved = had?.law === LAW ? DATA.filter((k) => JSON.stringify(had[k]) !== JSON.stringify(now[k])) : [];
  if (moved.length) { console.log(`refusing to write: ${moved.join(", ")} would change under ${LAW} (a change meant to alter results is a new version: bump LAW in trig-check.ts)`); process.exit(1); }
  fs.writeFileSync(FILE, JSON.stringify({ law: LAW, kernel: SIMMATH_ID, contract: CONTRACT, note: "inputs and outputs are IEEE-754 float64 bits, big-endian hex", ...now }, null, 1) + "\n"); console.log(`trig.json written (${LAW})`); process.exit(0); }
const { check, done } = suite("trig-check");
const { value: want, bad } = PH.parsedNow(FILE);   // conflict markers in the file are TR0's red, not a crashed suite
check("TR0 the trig vectors exist and parse", !!want, bad ? { bad } : undefined);
if (want) for (const k of ["sin", "cos", "atan2"] as const) {
  const off = (want[k] as string[][]).filter((row, i) => JSON.stringify(row) !== JSON.stringify(now[k][i]));
  check(`TR ${k}: the reference reproduces every pinned output bit for bit (${want[k].length} rows)`, want[k].length === now[k].length && !off.length, off.slice(0, 3));
}
check(`TRC the file says what a second reader must do: the kernel it pins (${SIMMATH_ID}) and its contract (the reference kernel's bits, not libm's; sin(pi/6) not 0.5 by design; port the kernel; the table only checks a port), as the kernel states them now`,
  want?.kernel === SIMMATH_ID && want?.contract === CONTRACT && bits(sinT(Math.PI / 6)) !== bits(0.5) && (want?.sin ?? []).some((r: string[]) => r[0] === bits(Math.PI / 6) && r[1] !== bits(0.5)), { kernel: want?.kernel, contract: want?.contract === CONTRACT || want?.contract });
{ const ROOT = fileURLToPath(new URL("../../", import.meta.url)); const F = "spec/conformance/trig.json";
  let r: any; try { r = PH.sameVersionChanged(ROOT, F, (f) => (fs.existsSync(ROOT + f) ? fs.readFileSync(ROOT + f, "utf8") : null), [{ law: "trig", versionOf: (x) => x?.law, data: [...DATA] }]); } catch (err: any) { r = { threw: PH.reason(err) }; }   // a throw (a record it can't read) is a red row, as N10's; a bug keeps its stack
  if (r.out?.length) console.log("     ", JSON.stringify(r).slice(0, 400)); const threw = "threw" in r;
  check(`TRV the file names its law's version (${LAW}), and an earlier trig.json under the same version (the base's, the previous) pinned the same outputs: a change in pinned output is a new version`, !threw && want?.law === LAW && !r.out.length, threw ? { threw: r.threw } : { law: want?.law, LAW, ...(r.unheld?.length ? { unheld: r.unheld } : {}) }); }   // a history that starts with no version: green, its reason kept

// ---- Components C-4: Wired events, 10 Hz swept trigger, tags & people tags, validated use hit coords ----
{
  const FOUNDER = "u-aaaaaaaaaaaaaaaaaaaa";
  const PLAYER1 = "u-bbbbbbbbbbbbbbbbbbbb";
  const PLAYER2 = "u-cccccccccccccccccccc";
  const fakeCustody = {
    operator: () => "ed25519:" + Buffer.alloc(32, 1).toString("base64url"),
    sequencer: () => "ed25519:" + Buffer.alloc(32, 2).toString("base64url"),
  };
  function makeC4World(onEvent?: (ev: any) => void) {
    let clock = 1000;
    const blobs = new Map<string, any>();
    const w: any = worldOf({
      name: "c4-test",
      entries: [],
      getBlob: (h: string) => blobs.get(h),
      putBlob: (v: any) => { const h = `sha256:${"0".repeat(64)}`; blobs.set(h, v); return h; },
      writeLine: () => {},
      now: () => clock,
      custody: fakeCustody,
      onEvent,
    });
    const r0 = request(w, FOUNDER, "create-world", { title: "C4 Test" });
    if (!r0.ok) throw new Error(`create-world failed: ${JSON.stringify(r0)}`);
    const engineKey = Object.keys(ENGINES)[0];
    const r1 = request(w, FOUNDER, "set", { id: "@world", component: "physics-engine", value: { engine: engineKey } });
    if (!r1.ok) throw new Error(`set physics-engine failed: ${JSON.stringify(r1)}`);
    return { w, setNow: (ms: number) => { clock = ms; } };
  }

  // C4-1: 8 m/s ball across a 0.14 m cup fires punt then swept enter carrying @thing, @by, @data.speed,
  // while a second ball 50 ms later is not blocked by ball 1's per-entrant cooldown.
  {
    const evs: any[] = [];
    const { w, setNow } = makeC4World((ev) => evs.push(ev));
    const cupR = request(w, FOUNDER, "create", {
      at: [0.5, 0.07, 0],
      components: {
        label: "Cup",
        zone: { shape: "cylinder", radius: 0.07, height: 0.14 },
        trigger: { detect: ["things"], tags: ["ball"], cooldown: 0.15 },
      },
    });
    const cupId = cupR.refs?.[0]?.id;
    const b1R = request(w, FOUNDER, "create", {
      at: [0.1, 0.04, 0],
      components: { label: "Ball 1", mesh: { shape: "sphere", size: [0.08, 0.08, 0.08] }, physics: { kind: "dynamic" }, tags: ["ball"] },
    });
    const b2R = request(w, FOUNDER, "create", {
      at: [0.1, 0.04, 0.2],
      components: { label: "Ball 2", mesh: { shape: "sphere", size: [0.08, 0.08, 0.08] }, physics: { kind: "dynamic" }, tags: ["ball"] },
    });
    const ball1 = b1R.refs?.[0]?.id;
    const ball2 = b2R.refs?.[0]?.id;
    request(w, PLAYER1, "move", { to: [0, 0, 0] });
    const puntR = request(w, PLAYER1, "punt", { id: ball1, v: [8, 0, 0] });
    const eng = new TriggerEngine(w);
    setNow(1100);
    eng.step(1100, [{ kind: "thing", id: ball1, p0: [0.1, 0.07, 0], p1: [0.9, 0.07, 0], speed: 8, by: PLAYER1 }]);
    // 50 ms later (inside 0.15 s cooldown): ball1 is cooled, ball2 is NOT blocked!
    setNow(1150);
    eng.step(1150, [
      { kind: "thing", id: ball1, p0: [0.1, 0.07, 0], p1: [0.9, 0.07, 0], speed: 8, by: PLAYER1 },
      { kind: "thing", id: ball2, p0: [0.1, 0.07, 0], p1: [0.9, 0.07, 0], speed: 8, by: PLAYER1 },
    ]);
    const puntIdx = evs.findIndex((e) => e.event === "punt" && e.thing === ball1 && e.by === PLAYER1);
    const b1Enters = evs.filter((e) => e.event === "enter" && e.from === cupId && e.thing === ball1);
    const b1EnterIdx = evs.findIndex((e) => e.event === "enter" && e.from === cupId && e.thing === ball1);
    const b2Enters = evs.filter((e) => e.event === "enter" && e.from === cupId && e.thing === ball2);
    check(
      "C4-1 8 m/s ball across 0.14 m cup fires punt then swept enter carrying thing/by/data.speed, and ball 2 50 ms later is not blocked by ball 1's per-entrant cooldown",
      puntR.ok && puntIdx >= 0 && b1EnterIdx > puntIdx &&
      b1Enters.length === 1 && b1Enters[0].by === PLAYER1 && b1Enters[0].data?.speed === 8 &&
      b2Enters.length === 1 && b2Enters[0].by === PLAYER1 && b2Enters[0].data?.speed === 8,
      { puntR: puntR.ok, puntIdx, b1EnterIdx, b1Enters, b2Enters },
    );
  }

  // C4-2: Disconnect inside a zone clears keep:"live" person vars to null, fires leave + last-leave,
  // then fires @world gone with @by preserved before clearing @person:<by>/tags.
  {
    const evs: any[] = [];
    let tagsDuringGone: string[] | null = null;
    const { w, setNow } = makeC4World((ev) => {
      evs.push(ev);
      if (ev.event === "gone") tagsDuringGone = getPersonTags(w.play, ev.by);
    });
    const zR = request(w, FOUNDER, "create", {
      at: [0, 1, 0],
      components: {
        label: "ArenaZone",
        zone: { shape: "box", size: [2, 2, 2] },
        trigger: { detect: ["bodies"] },
        "var:it": { type: "person", keep: "live", changedBy: "basic" },
      },
    });
    const zoneId = zR.refs?.[0]?.id;
    request(w, PLAYER1, "var", { id: zoneId, name: "it", value: PLAYER1 });
    setPersonTag(w.play, PLAYER1, "team:red");
    setPersonTag(w.play, PLAYER1, "runner");
    const eng = new TriggerEngine(w);
    setNow(1500);
    eng.step(1500, [{ kind: "body", id: PLAYER1, p0: [3, 1, 0], p1: [0, 1, 0] }]);
    const countInside = w.play.get(`${zoneId}/trigger.count`)?.value;
    evs.length = 0;
    setNow(2000);
    const disc = eng.disconnectActor(PLAYER1, 2000);
    const varAfter = w.play.get(`${zoneId}/var:it`)?.value;
    const countAfter = w.play.get(`${zoneId}/trigger.count`);
    const tagsAfter = getPersonTags(w.play, PLAYER1);
    const names = evs.map((e) => e.event);
    const goneEv = evs.find((e) => e.event === "gone");
    check(
      "C4-2 disconnect inside a zone clears keep:'live' person vars to null, fires leave + last-leave, then fires @world gone with by preserved before clearing @person:<by>/tags",
      countInside === 1 && varAfter === null && countAfter === null &&
      disc.clearedVars.includes(`${zoneId}/var:it`) &&
      JSON.stringify(names) === JSON.stringify(["leave", "last-leave", "gone"]) &&
      goneEv?.from === "@world" && goneEv?.by === PLAYER1 &&
      Array.isArray(tagsDuringGone) && (tagsDuringGone as string[]).includes("team:red") &&
      tagsAfter.length === 0,
      { countInside, varAfter, countAfter, names, goneEv, tagsDuringGone, tagsAfter },
    );
  }

  // C4-3: "team:red" matches tags: ["team:*"] and who: "tag:team:red", and replaces "team:blue".
  {
    const evs: any[] = [];
    const { w, setNow } = makeC4World((ev) => evs.push(ev));
    setPersonTag(w.play, PLAYER1, "team:blue");
    const teamBefore = getPersonTeam(w.play, PLAYER1);
    setPersonTag(w.play, PLAYER1, "team:red");
    const p1Tags = getPersonTags(w.play, PLAYER1);
    const teamAfter = getPersonTeam(w.play, PLAYER1);
    setPersonTag(w.play, PLAYER2, "team:blue");

    const gateR = request(w, FOUNDER, "create", {
      at: [0, 1, 0],
      components: {
        label: "RedGate",
        zone: { shape: "box", size: [2, 2, 2] },
        trigger: { detect: ["bodies"], who: "tag:team:red", tags: ["team:*"] },
      },
    });
    const gateId = gateR.refs?.[0]?.id;
    const eng = new TriggerEngine(w);
    setNow(1200);
    eng.step(1200, [
      { kind: "body", id: PLAYER1, p0: [3, 1, 0], p1: [0, 1, 0] },
      { kind: "body", id: PLAYER2, p0: [3, 1, 0], p1: [0, 1, 0] },
    ]);
    const enters = evs.filter((e) => e.event === "enter" && e.from === gateId);
    check(
      "C4-3 'team:red' matches tags:['team:*'] and who:'tag:team:red', replaces 'team:blue', and gates trigger entry",
      teamBefore === "blue" && teamAfter === "red" &&
      p1Tags.includes("team:red") && !p1Tags.includes("team:blue") &&
      matchesAnyTagPattern(p1Tags, ["team:*"]) &&
      matchesWho("tag:team:red", "basic", p1Tags) &&
      !matchesWho("tag:team:blue", "basic", p1Tags) &&
      enters.length === 1 && enters[0].by === PLAYER1,
      { teamBefore, teamAfter, p1Tags, enters },
    );
  }

  // C4-4: Raycast use validates local @data.{point, uv} (dropping out-of-AABB forged points),
  // and literal-person trigger.follow without "follow" consent resolves to null.
  {
    const evs: any[] = [];
    const { w } = makeC4World((ev) => evs.push(ev));
    const mkTarget = request(w, FOUNDER, "batch", {
      requests: [
        { verb: "create", args: { id: "$root", components: { label: "Board", "object-root": {}, events: { on: ["use"] } } } },
        { verb: "create", args: { id: "$panel", part: true, components: { label: "Panel", parent: { to: "$root" }, mesh: { shape: "box", size: [1, 1, 1] } } } },
      ],
    });
    const rootId = mkTarget.ids?.["$root"];
    const partId = mkTarget.ids?.["$panel"];

    // Valid point inside partId's local AABB [[-0.5, 0, -0.5], [0.5, 1, 0.5]], out-of-range uv clamped to [0, 1]^2
    const u1 = request(w, PLAYER1, "use", { id: partId, args: { point: [0.2, 0.5, 0.1], normal: [0, 2, 0], uv: [1.5, -0.2] } });
    // Forged point > 0.25 m outside partId's local AABB -> dropped!
    const u2 = request(w, PLAYER1, "use", { id: partId, args: { point: [5.0, 0.5, 0.1], uv: [0.4, 0.6] } });
    const useEvs = evs.filter((e) => e.event === "use" && e.from === rootId);

    // Literal-person trigger.follow without "follow" consent resolves to null
    const noConsentStr = resolveTriggerFollow(PLAYER1, { presence: w.presence });
    const noConsentObj = resolveTriggerFollow({ person: PLAYER1, bone: "head" }, { presence: w.presence });
    w.presence.consent = { [PLAYER1]: { follow: true } };
    const withConsent = resolveTriggerFollow(PLAYER1, { presence: w.presence });
    const folR = request(w, FOUNDER, "create", {
      at: [0, 1, 0],
      components: {
        label: "FollowZone",
        zone: { shape: "sphere", radius: 1.5 },
        trigger: { detect: ["bodies"], follow: PLAYER1 },
      },
    });
    const folId = folR.refs?.[0]?.id;
    const zDesc = triggerZoneOf(w.state(), folId, { play: w.play, presence: w.presence });

    check(
      "C4-4 raycast use validates local data.{point, uv} (clamping uv, dropping forged out-of-AABB points) and literal-person trigger.follow fails closed without follow consent",
      u1.ok && u2.ok && useEvs.length === 2 &&
      useEvs[0].data?.part === partId &&
      JSON.stringify(useEvs[0].data?.point) === JSON.stringify([0.2, 0.5, 0.1]) &&
      JSON.stringify(useEvs[0].data?.normal) === JSON.stringify([0, 1, 0]) &&
      JSON.stringify(useEvs[0].data?.uv) === JSON.stringify([1, 0]) &&
      useEvs[1].data?.point === undefined &&
      JSON.stringify(useEvs[1].data?.uv) === JSON.stringify([0.4, 0.6]) &&
      noConsentStr === null && noConsentObj === null &&
      withConsent?.kind === "person" && withConsent?.personId === PLAYER1 &&
      zDesc?.excludedPerson === PLAYER1,
      { u1, u2, useEvs, noConsentStr, noConsentObj, withConsent, excludedPerson: zDesc?.excludedPerson },
    );
  }
}
done();
