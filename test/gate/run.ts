// test/gate/run.ts — the protocol gate: every test suite (test/labs/ holds the manual checks, which aren't tests), one
// command, three required lanes.
//   bun test/gate/run.ts                 the declared gate (= bun run test:protocol): core, then main, then browser
//   bun test/gate/run.ts hostile phys    only the named suites (a PARTIAL run: it says so, and it is not the gate)
//   bun test/gate/run.ts --lane core     only one lane (core | main | browser), also PARTIAL
//   bun test/gate/run.ts --shard 2/6     shard 2 of 6 (1-based; shard.ts packs SUITES by this OS's times); the gate is all 6 merged by merge-receipts.ts
//   bun test/gate/run.ts --shard 2/6 --plan   say what shard 2 of 6 would run (its suites, the partition's hash) and stop: nothing runs
//   bun test/gate/run.ts --manifest      print the suite table docs/contributing/GATE-MANIFEST.md carries (generated from here)
//   bun test/gate/run.ts --check-manifest   exit 1 if the doc's table is not what --manifest prints
//   bun test/gate/run.ts --write-manifest   rewrite the doc's generated block with what --manifest prints
//   bun test/gate/run.ts --siblings      fetch, pin and build the sibling repos (SIBLINGS, below) in .siblings/, and install the packages that take them
//   bun test/gate/run.ts --library <dir>    clone (or move) the asset library to its pin at <dir>, for EIDOVERSE_DIR
//   bun test/gate/run.ts --receipt <file>   also write a JSON receipt of this run (head, OS, runtimes, library, scratch dir, per-suite results and output hashes)
//   bun test/gate/run.ts --scratch-out <file>   append `scratch=<the gate's temp dir>` to <file> as soon as it exists (CI: $GITHUB_OUTPUT)
// Lanes, all required: CORE (transaction + security: the authority, access, durability, the reset race, identity, scars,
// no-v1, one vocabulary) runs first and stops the gate on any failure; MAIN is every other non-browser suite; BROWSER is
// every suite that drives a headless Chromium (no Chromium = the gate FAILS and names CHROME; it never skips).
// Each suite runs in its own process GROUP with its own timeout, HOME, TMPDIR and scratch (the gate's temp dir, removed
// after each suite); on exit, timeout or Ctrl-C the gate kills the whole group, so nothing a suite leaves in its group outlives it (POSIX: a fixture that detaches kills its own; a Windows job holds those too).
// Runtimes are pinned in package.json "engines" and checked before anything runs. The end prints passed / failed /
// skipped (with reasons) / optional-not-run, and exits nonzero on any failure or any skip.
// Suites mark: a failed check `FAIL …` or `✗ …`; a skipped check `SKIP <name>: <why>` (fails the gate: every lane is
// required); exit code 77 = the whole suite skipped (fails the gate); `OPTIONAL <name>: <why>` = an optional extension
// that did not run (host data, the lab's control arm) — counted and listed, never a failure.
//   PROTOCOL_LAB=<protocol lab checkout>   also run the control arms (common.ts)
//   PROTOCOL_WORLDS=<dir>[:<dir>…] (`;` on Windows)         also sweep / oracle a host's own world logs (the repo's fixtures always)
//   CHROME=<chromium binary>                the browser lane's Chromium (else chrome.ts findChrome: playwright's, else the OS's Chrome/Edge)
//   PYTHON=<python3>                        the interpreter of every suite that runs Python (else python3 on PATH)
//   PROTOCOL_KEEP=1                         keep the gate's temp dir to read
//   PROTOCOL_TIMEOUT_SCALE=<factor>         multiply every suite's timeout (a very slow host: 2)
//   PROTOCOL_HEADLESS_LOCK=<file> PROTOCOL_PERF_GUARD=<script>   run browser suites under a host's flock + perf guard
import { killSuiteAsync, killSuiteAtExit, stillRunning, suiteMembersAsync, winJob, type WinJob } from "./procgroup.ts";
import { findChrome } from "./chrome.ts";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs"; import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { ENGINE, controlNote, siblingBuiltAt } from "./common.ts";
import { failLines, outputKeeper, setAside, type Lane, SUITES, CORE, BROWSER, ORDER, browserLauncher, generatedBlock, inheritedEnv, laneOf, localImports, shapeProblems, spliceGenerated, suitePath } from "./suites.ts";
import { DEFAULT_SECONDS, loadTimes, parseShard, partition, partitionHash, untimed as untimedIn } from "./shard.ts";


// what a suite needs beyond bun and this checkout (a scratch dir, loopback ports: every suite may use those)
const NEEDS: Record<string, string> = { conformance: "python3 + cryptography", simckpt: "python3 + cryptography", freeze: "python3", pretrans: "python3", "migrate-identities": "python3" };
for (const n of BROWSER) NEEDS[n] = "Chromium";
// suites outside the browser lane that read the asset library, read-only: knockdown's ragdoll needs a real rig (with none
// it falls back to the canned slump, which is what its rows reject); scale's I4 walks two of its GLBs; sky-engine-contract
// runs its sky engine beside the sky suites' fake
const READS_LIBRARY = new Set(["knockdown", "body-runtime", "scale", "poseclip-parity", "held-pose-parity", "body-state-rigs", "modclose-support", "seat-lifecycle", "sky-engine-contract"]);
for (const n of READS_LIBRARY) NEEDS[n] = "EIDOVERSE_DIR";   // the manifest says so: preflight refuses these without the library
// seconds each suite took on the reference host (WSL2, 16 threads, 7 GB; 2026-10-18, one suite at a time, inside this gate's
// hermetic env; the browser lane from the house gate's run the same day). The timeout
// is 5x that, at least 180 s: a slow host gets room, a hung suite is still killed.
const EXPECT: Record<string, number> = {
  "water-preview": 3, "seatlab-measure": 1,
  "reachlive": 2, "ragdoll": 1.4, "landmarks": 0.1, "agent-reach": 0.2, "blockers-mutants-f": 14,
  "ktx2-resize": 0.5, "vrm-ktx2-mark": 0.1, "lod-budget": 1.7,   // gated by ungated step 3: one run alone on a 16-thread WSL2 host (12-03)
  "image-upload": 2, "audio-upload": 2, "xrpanels-contract": 0.5, "captionbot": 6, "captionbot-cli": 25, "body-state-rigs": 1, "held-pose-parity": 3, "modclose-support": 3,   // gated by the ungated prune: one run alone on a 16-thread WSL2 host (12-02)
  "auth": 4, "sfu": 22, "sfu-verb-gate": 14, "keepalive": 15, "chatbridge": 15, "one-libvips": 22, "typing-relay": 42, "ragdoll-floor": 33, "door-cap-gate-live": 13, "heightmap-readiness": 6, "snap-settle": 5,   // gated by the #333 trim: one run on the proposal's host
  "agent-mesh-collision": 92, "kernel": 0.5, "hygiene": 0.4, "paths": 0.3, "shard": 1, "trig": 0.2, "laws": 0.3, "engine": 0.6, "nov1": 0.7, "vocab": 3.5, "nonumber": 1.4, "hostile": 0.3, "attack": 1.5,
  "determinism": 0.1,
  "libfile": 0.1, "gaps": 5.6, "phys": 3.9, "physlive": 1.2, "phystick": 5.7, "sclock": 2.8, "physseeds": 2.1,
  "eidosim": 12, "eidosim-live": 1.5, "mover": 4.5, "zone-water": 0.6, "climb-env": 0.5, "drive": 0.6, "physics-volume": 0.5, "water-vectors": 0.2, "avatar": 1, "remotes-limp-edge": 0.5, "colliders": 0.2, "collider-off-bodies": 2, "replay": 0.4,
  "conformance": 2.9, "sweep": 0.3, "oracle": 0.4, "importer": 1.2, "translate": 6, "eidosim-v1": 0.2, "inplace": 15, "migrate-identities": 1.7, "oldworlds": 1.2, "browser": 1.5, "descriptors": 0.1,
  "light-readers": 0.4, "ghost-mesh-size": 12, "boot-init": 0.5, "editor-range": 0.3, "editschema": 0.5, "scriptcard-expect": 0.5, "grant-command": 0.3, "custody-save": 0.1, "consent-scripts-list": 2, "killz-slumped": 32, "getup-floor": 3, "arrival-hold": 0.5, "arrivalhold": 0.5, "geom-followup": 1, "grant-until": 1, "lite-graph": 1, "first-name-account": 1, "retired-commands": 1, "animnames-retry": 2.5, "panels": 1, "surface-hold": 19, "particles": 1, "shadow-fade": 1, "frames-layout": 1, "models-field": 1, "environment-realizer": 0.3,
  "role-grammar": 0.3, "rot": 0.1, "onepose": 0.3, "msgrate": 2.8, "upload-cap": 0.6, "dismount-height": 0.2, "helm-leave": 0.2, "build-gate": 0.3,
  "capsule-recovery": 10, "debug-tabs": 0.3, "governor-xr": 0.2, "unknown-comp": 1.1, "reach-order": 1.5,
  "editcommit": 0.8, "hierarchy-commit": 0.6, "verbclasses": 0.0, "authority-layers": 0.0, "authority": 9.0,
  "object-root": 1.2, "ids": 1.4, "scars": 1.0, "r8": 0.9, "r9": 1.5, "r10": 1.7, "r11": 0.6, "names": 2.1, "parity": 5.4,
  "directory": 13, "keyhints": 0.0, "client": 60, "refusedjoin": 150, "upgrade": 70, "server": 40, "identity": 42,
  "fork-reset": 6.0, "fork-copy": 3.4, "reset-race": 0.4, "txn": 0.8, "txn-mutants": 11, "scripts": 48, "scripting": 2, "grab": 3.8, "shove": 2.0, "shove-walker": 0.1, "own-names": 0.1, "rand": 0.3,
  "agentshove": 165, "hands": 1.2, "reset": 1.7, "settle": 5.4, "disabled": 1.2, "histdiff": 0.3, "reachgate": 22,
  "consent": 0.0, "gates": 0.1, "consent-client": 0.2, "media-trust-tabs": 0.1, "confirmcenter": 0.5, "windows-guard": 0.5, "history-rows": 0.6, "scale": 125, "roles": 3.1, "access": 8.3, "batch2": 1.9,
  "describe-particles": 1.1, "client-b2": 19, "water-cross": 90, "render-real": 60, "build": 1.5, "counter": 2.2, "build-client": 8.1, "multi-move-browser-a": 95, "multi-move-browser-b": 80, "shiplist": 1.7,
  "shiplist-probe": 197, "agenttools": 20, "presence": 10, "modhole": 0.1, "xss-probe": 15, "pretrans": 2.8,
  "soundclock": 0.2, "eidomodel": 0.7, "party-probe": 48, "colour-picker": 8.1, "lock-strength": 10, "swim-lists": 10, "alias": 0.4, "navgrid": 64,
 "places": 130, "storey-walk": 1.5, "shape-attach": 0.7, "shape-physics": 0.7,
  // blockers-mutants-a…e: 110 s each is a per-piece budget carried across the 11-29 split (a–d) and copied for e, not a reference-host
  // measurement; e took 224 s in one local 16-shard gate (11-29). Re-measure the five on the reference host
  "shape-import": 0.4, "buildcheck": 18, "buildcheck-queue": 7.4, "buildcheck-route": 22, "client-tools": 202, "door-is-error": 280, "flight-exit": 3, "history-request": 0.3, "skystamp": 0.5, "normative": 0.2, "predict-pending": 0.5, "last-world": 0.6, "event-wire": 0.1, "setup": 3, "named-pose": 2.6, "net-send-shape": 1, "navgrid-rows": 6.3, "one-binding": 0.3, "blockers-mutants-a": 110, "blockers-mutants-b": 110, "blockers-mutants-c": 110, "blockers-mutants-d": 110, "blockers-mutants-e": 110, "screenshots": 9, "snapframe-render": 0.1, "anim-backpressure": 0.3,
  "remotes-lifecycle": 1,
  "voicesfu-recovery": 0.3,
  "bodygate": 0.5,
  "vrm-license": 0.5,
  "anim-wire": 6,
  "lod-policy": 0.3, "lod-client": 20,
  "simmath": 1, "settled-pose": 0.5, "pose-provenance": 0.5,
  "selfpose": 0.2, "ammodoll": 8.4, "armsolve": 0.2, "avatar-perf": 0.5, "avatar-stamp": 0.3, "body-shadow-gate": 0.3, "body-state-bundle": 0.2, "bodyscale": 0.7, "firstperson-plate": 0.5, "flight": 0.5, "plateanchor": 0.3, "platecard": 0.3, "typing-pill": 0.4, "pose-handler": 0.2, "poseclip-parity": 0.2, "posture-tiles": 0.5, "reach": 0.2, "reachwire": 0.2,
  "glbperf-file": 0.3, "image-lie": 0.2, "ktx2-tf-purge": 0.3, "optimize-pump": 11.5, "store-variants": 33, "object-lod": 55, "seat-lifecycle": 16, "name-snowball": 0.3, "variant-status": 0.2, "attention": 0.7, "chat-log": 0.2, "chat-resync-wire": 0.2, "components-inspector": 0.8, "edittheme": 0.3, "seats-store": 0.9, "forecast": 0.2, "captions": 0.2,
  "body-state": 8, "body-runtime": 0.5, "glb2vrm": 1, "replica-freeze": 0.5, "transmission": 0.5,
  "actions": 0.2, "audioctx": 0.2, "author-wire": 0.2, "backend-choice": 0.2, "blank-part-uvs": 0.3, "blueprint": 1.2, "buoyancy": 0.2, "bus-events": 0.2, "component-needs": 0.6, "components-corpus": 0.2, "config-env": 0.2, "door-bone-list": 0.3, "door-media-whitelist": 0.2, "drag-q": 0.2, "dwell": 0.2, "fetchbytes": 0.5, "finger-curl": 0.2, "flora": 0.2, "fp-view": 0.2, "frames-resize": 0.2, "full-detail": 0.2, "headset-seen": 0.2, "heightmap-route": 1.2, "icons": 0.2, "idle-stall": 22.8, "lamp-skin": 0.3, "avatar-lamp": 0.3, "render-real-verdict": 0.2, "lamp-slot-policy": 0.5, "library-decode": 2.6, "lite-choice": 0.2, "locomotion-clip": 0.2, "look": 0.2, "mention-regex": 0.2, "mkconfig": 0.3, "motioneval": 0.2, "namereveal": 0.2, "native-login": 0.2, "particles-host": 0.2, "parts": 0.2, "put-settle": 0.2, "quadcolour": 1.1, "render-aside": 0.3, "render-health": 0.2, "renderer-join": 0.2, "request-body-cap": 1.2, "selection": 0.2, "server-clock-readers": 0.2, "splash-lifecycle": 0.5, "structure-collider": 0.2, "structure-edit": 0.2, "structure-field": 0.2, "structure-route": 0.3, "structure-threshold": 0.3, "support": 0.3, "supportclass": 0.2, "terrainshape": 0.2, "token-registry": 0.2, "track-teleport": 0.2,
  "sfu-adapter": 0.5, "tts-fault": 0.5, "snapframe": 2, "sky-bakelock": 0.3, "sky-swapchain": 0.3, "gpulost": 0.3, "sfu-mic-intent-race": 0.3, "voicesfu-devtrack": 0.3, "sfu-mic-gated": 0.3, "ttsrow": 0.5, "mic-ptt": 7.2, "relay-decision": 0.2, "spoken-form": 0.2, "voice-wire": 2, "sky-lifecycle": 0.2, "sky-engine-contract": 0.3, "sky-domes": 0.1, "sky-bands": 0.0, "sky-banded-bake": 3,
  "seatcore": 0.3, "dock": 2.5, "dropdown": 0.3, "settings-panels": 0.5, "bodies-wear": 1, "clickuse": 0.3, "perfscope": 0.5, "served-routes": 2.5, "tick": 1, "framebudget": 1, "draw-batches": 0.3, "shaderlang": 0.3, "shader-emit": 0.6, "instances": 0.3, "bodysim": 0.5, "scheduler": 0.3, "server-clock": 1.5, "route-shape": 1.2, "clientlog": 3.5, "lantern": 1, "gputime": 2.6, "euler": 0.3, "layers": 0.2, "other-body-pose": 6, "presence-session": 1.5, "chat-scrollback": 10.5,
  "xr-entry-effects": 0.2, "xr-session-lifecycle": 0.2, "xrpanels": 0.3, "xrpass": 0.3, "xrpixelratio": 0.2, "xrpointer": 0.2, "xrshadow": 0.2, "voice-wire-mutation": 10.5, "voicesource-real": 0.2, "vrmheight": 0.6, "waterkind": 0.5, "wiring": 0.2, "presence-clock": 0.3, "eidoindex-store": 0.3, "render-census": 0.3, "worldentity": 1.4, "edit-tabs": 0.1, "manifest": 0.2, "hierarchy": 17, "worn-name": 0.1, "voicebot": 3, "water-lifecycle": 1.8, "walk-support-lifecycle": 0.8, "worlds-route": 2.8,
  "vrmic-exec": 0.5, "xr-nullfb": 0.3, "xr-headset-entry-probe": 20, "xr-confirm": 25, "xr-lifecycle": 28, "xr-quad-softswap": 22, "xr-eye-binding": 2, "htmlmesh-pick": 3, "voiceconsent": 0.3,
  "xr-session": 26, "xr-mirror": 60, "vrmic": 60, "xr-pointer": 60, "xr-quad-colour": 60, "htmlmesh-wrap": 2,   // ungated step 6 (XR): one run alone on a 16-thread WSL2 host, load 5-13, was 26/55/56/54/53/1.6 s (12-06); the four near a minute at 60, the per-probe budget
  "emenu-probe": 59, "capnotice-probe": 59, "boot-check": 30, "syncgate-probe": 19, "logo-probe": 31, "lite-banner-probe": 44, "snap-at-probe": 42, "library-badge-probe": 56, "panels-tour-probe": 46,   // ungated step 6 (HUD): the larger of suite-times.json's Linux time and one run alone here (12-10, load 10-25)
  "reexport-binding": 0.3, "schema-layers": 0.3, "picture-note": 0.3, "realized-lifecycle": 0.7, "components-wire": 1.2, "grass-quality": 0.3, "rebuild": 1,
  "skywatch": 1.3,
  "stdio-door": 14,
  "panels-schema": 0.3,
  "join-rfc005": 20,
  "denoise": 6,
  "micstate": 0.6,
  "micgate-onset": 0.1, "mictoggle-glyph": 6.4, "mic-meter-gate": 1.6, "voicemouths-cue": 16, "stt-mute": 3.1,
  "xr-unit": 1.5, "assets-unit": 1.0, "client-ui-pure": 0.5, "client-dom-ui": 0.5, "client-boot-pure": 1.0, "clock-pure": 0.5, "body-state-unit": 0.5, "stt-unit": 3.5,
  "optimize-unit": 1.0, "routes-env": 1.5, "server-unit": 1.0, "server-msg-gate": 0.5, "server-seq-routes": 3.0, "proto-pure": 3.5,
};
// PROTOCOL_TIMEOUT_SCALE=<factor> stretches (or, to test the kill, shrinks) every timeout; the manifest shows factor 1
const TIMEOUT_SCALE = Number(process.env.PROTOCOL_TIMEOUT_SCALE ?? 1) > 0 ? Number(process.env.PROTOCOL_TIMEOUT_SCALE ?? 1) : 1;
const baseTimeout = (name: string) => Math.max(180, Math.ceil((EXPECT[name] ?? 60) * 5));
const timeoutOf = (name: string) => Math.max(1, Math.round(baseTimeout(name) * TIMEOUT_SCALE));

// ---- the declared runtimes (package.json "engines": the one place) ----
const ENGINES: Record<string, string> = JSON.parse(fs.readFileSync(ENGINE + "package.json", "utf8")).engines ?? {};
const verOf = (s: string | undefined) => (s?.match(/\d+(?:\.\d+)*/)?.[0] ?? "").split(".").map(Number);

type Result = { name: string; lane: Lane; status: "pass" | "fail" | "skip"; why?: string; ms: number; rowSkips: string[]; optional: string[]; leftovers: number; outSha256?: string };


function manifest() {
  const rows = ["| suite | lane | file | needs | expected | timeout |", "|---|---|---|---|---|---|"];
  // no row numbers and no totals: a new suite changes only its own row (PG31). Callers refuse a malformed SUITES first (SHAPE)
  for (const name of ORDER) { const file = SUITES.find(([n]) => n === name)![1];
    rows.push(`| ${name} | ${laneOf(name)} | \`${path.relative(ENGINE, suitePath(file)).split(path.sep).join("/")}${file.includes(" ") ? " " + file.split(" ").slice(1).join(" ") : ""}\` | ${NEEDS[name] ?? "bun"} | ${EXPECT[name] !== undefined ? `${EXPECT[name]} s` : "?"} | ${baseTimeout(name)} s |`); }
  return rows.join("\n");
}
const DOC = ENGINE + "docs/contributing/GATE-MANIFEST.md", BEGIN = "<!-- BEGIN GENERATED: bun test/gate/run.ts --manifest -->", END = "<!-- END GENERATED -->";
function manifestDrift(): string | null {
  if (!fs.existsSync(DOC)) return `${path.relative(ENGINE, DOC).split(path.sep).join("/")} is missing`;
  const t = fs.readFileSync(DOC, "utf8"), at = generatedBlock(t, BEGIN, END);
  if (!at) return `${path.relative(ENGINE, DOC).split(path.sep).join("/")} has no generated block, or more than one (${BEGIN} … ${END})`;
  return t.slice(at.a, at.b).replace(/\r\n/g, "\n").trim() === manifest().trim() ? null   // a Windows checkout may carry CRLF
     : `${path.relative(ENGINE, DOC).split(path.sep).join("/")}'s suite table is not what --manifest prints (bun test/gate/run.ts --write-manifest rewrites it)`;
}

const argv = process.argv.slice(2);
const VALUED = ["--lane", "--receipt", "--scratch-out", "--library", "--shard"];
const valueOf = (flag: string) => argv.includes(flag) ? argv[argv.indexOf(flag) + 1] ?? null : null;
// an old receipt at this path must not outlive a run that stops early (merge-receipts would read it as this run's)
{ const r = valueOf("--receipt"); if (r && !r.startsWith("--") && !argv.includes("--plan")) fs.rmSync(r, { force: true }); }
const headOf = (dir: string) => { const r = spawnSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }); return r.status === 0 ? r.stdout.trim() : null; };
// The browser pages load the asset library (Skye's toolkit modules, sky, avatars): a separate public repo, pinned here.
// Declared like Chrome: required for the browser lane, fetched only by --library, never read from a guessed path.
const LIBRARY_REPO = "https://github.com/SkyeShark/eidoverse-video.git";
const LIBRARY_PIN = "9acc1528b2febac11338107645ef500a95985ca5";   // the library's PUBLIC head (10-19: e9f80d02 was a local snapshot, unfetchable by CI)
// mcpl/ and services/captionbot/ take sibling repos by path (file:…/.siblings/<dir>). The gate owns that closure
// (Mica, #260 r3; tel0s 11-06): ONE place pins them (here), --siblings checks them out in .siblings/
// (gitignored; never a developer's working copy beside the checkout) and installs their consumers from the lockfiles, and
// deploy/deploy-vps.sh runs the same --siblings, so prod imports the pinned builds too. The preflight refuses a consumer
// whose node_modules copy isn't the pin's build.
// build: whether the gate's suites import it (its package main is dist/, which only `tsc` makes). agent-framework is only
// resolved by bun install, never imported by a gate suite, so it isn't built.
const SIBLINGS: [dir: string, url: string, commit: string, build: boolean][] = [
  ["agent-framework", "https://github.com/anima-research/agent-framework.git", "2f05c28e1923b7d07c6c6322b871303bd0d2d8d5", false],
  ["mcpl-core-ts", "https://github.com/anima-research/mcpl-core-ts.git", "e17f773a9247c41d5c872d760aac7f243748d134", true],
  ["voice-kit", "https://github.com/anima-research/voice-kit.git", "b0699db3afd7e78de7d5d49f3ca4f0f5694887b3", true],   // services/captionbot's STT seam
];
const SIBLINGS_DIR = path.join(ENGINE, ".siblings");
const siblingAt = (dir: string) => path.join(SIBLINGS_DIR, dir);
/** Packages in this repo whose own package.json takes a sibling (file:): --siblings installs them once the siblings are built. */
const SIBLING_USERS = ["mcpl", "services/captionbot"];
/** Each sibling a package takes, read from its package.json: {pkg, name, dir, commit, build, spec}; `at` is where the spec points. */
const CONSUMERS = SIBLING_USERS.flatMap((pkg) => { const j = JSON.parse(fs.readFileSync(path.join(ENGINE, pkg, "package.json"), "utf8"));
  return Object.entries({ ...j.dependencies, ...j.optionalDependencies } as Record<string, string>).flatMap(([name, spec]) => {
    const s = spec.startsWith("file:") ? SIBLINGS.find(([dir]) => path.basename(spec) === dir) : undefined;
    return s ? [{ pkg, name, dir: s[0], commit: s[2], build: s[3], at: path.resolve(ENGINE, pkg, spec.slice(5)) }] : []; }); });
const builtCopy = (c: typeof CONSUMERS[number]) => siblingBuiltAt(path.join(ENGINE, c.pkg, "node_modules", c.name));
const siblingHead = (dir: string) => headOf(siblingAt(dir));
if (argv.includes("--siblings")) {
  for (const c of CONSUMERS) if (c.at !== siblingAt(c.dir)) { console.error(`--siblings: ${c.pkg}/package.json takes ${c.name} from ${c.at}, not ${siblingAt(c.dir)}`); process.exit(1); }
  fs.mkdirSync(SIBLINGS_DIR, { recursive: true });
  for (const [dir, url, commit, build] of SIBLINGS) {
    const at = siblingAt(dir);
    if (!fs.existsSync(at)) { const c = spawnSync("git", ["clone", "-q", url, at], { stdio: "inherit" }); if (c.status !== 0) { console.error(`--siblings: cloning ${url} failed`); process.exit(1); } }
    if (siblingHead(dir) !== commit) {
      spawnSync("git", ["-C", at, "fetch", "-q", "origin", commit], { stdio: "inherit" });
      const c = spawnSync("git", ["-C", at, "checkout", "-q", commit], { stdio: "inherit" });
      if (c.status !== 0) { console.error(`--siblings: ${dir} could not check out ${commit}`); process.exit(1); }
    }
    if (build && siblingBuiltAt(at) !== commit) { fs.rmSync(path.join(at, "dist", ".built-at"), { force: true }); for (const step of [["install"], ["run", "build"]]) {
      const c = spawnSync(process.execPath, step, { cwd: at, stdio: "inherit" });
      if (c.status !== 0) { console.error(`--siblings: \`bun ${step.join(" ")}\` failed in ${dir}`); process.exit(1); }
    } fs.writeFileSync(path.join(at, "dist", ".built-at"), commit + "\n"); }   // a dist/ built at another commit is rebuilt
    console.log(`  ${dir.padEnd(16)} ${commit.slice(0, 12)}${build ? " built" : ""}  ${at}`);
  }
  // --frozen-lockfile fails on a missing sibling where a plain install drops an optional one without a word
  for (const pkg of SIBLING_USERS) {
    const c = spawnSync(process.execPath, ["install", "--frozen-lockfile"], { cwd: path.join(ENGINE, pkg), stdio: "inherit" });
    if (c.status !== 0) { console.error(`--siblings: \`bun install --frozen-lockfile\` failed in ${pkg}`); process.exit(1); }
    console.log(`  ${pkg.padEnd(16)} installed`);
  }
  process.exit(0);
}
// --library <dir>: the pinned asset library at <dir> (cloned, or moved to the pin), for EIDOVERSE_DIR=<dir>
if (argv.includes("--library")) {
  const want = valueOf("--library");
  if (!want || want.startsWith("--")) { console.error("--library <dir>: where the asset library goes (then EIDOVERSE_DIR=<dir>)"); process.exit(2); }
  const at = path.resolve(want);
  if (!fs.existsSync(at)) { const c = spawnSync("git", ["clone", "-q", "--filter=blob:none", LIBRARY_REPO, at], { stdio: "inherit" }); if (c.status !== 0) { console.error(`--library: cloning ${LIBRARY_REPO} failed`); process.exit(1); } }
  if (headOf(at) !== LIBRARY_PIN) {
    if (spawnSync("git", ["-C", at, "cat-file", "-e", `${LIBRARY_PIN}^{commit}`]).status !== 0) spawnSync("git", ["-C", at, "fetch", "-q", "--filter=blob:none", "origin", LIBRARY_PIN], { stdio: "inherit" });
    const c = spawnSync("git", ["-C", at, "checkout", "-q", LIBRARY_PIN], { stdio: "inherit" });
    if (c.status !== 0) { console.error(`--library: ${at} could not check out ${LIBRARY_PIN}`); process.exit(1); }
  }
  console.log(`  library   ${LIBRARY_PIN.slice(0, 12)}  ${at}`);
  process.exit(0);
}
// one check of the suite lists for the manifest commands and the preflight: a duplicate name would print a wrong row
const SHAPE = shapeProblems(SUITES, CORE, BROWSER);
if (SHAPE.length && ["--manifest", "--write-manifest", "--check-manifest"].some((f) => argv.includes(f))) {
  console.error(`protocol gate: the manifest can't be printed, written or checked, because test/gate/suites.ts has these problems:\n${SHAPE.map((p) => `  - ${p}`).join("\n")}`); process.exit(1); }
if (argv.includes("--manifest")) { console.log(manifest()); process.exit(0); }
if (argv.includes("--write-manifest")) { const t = fs.existsSync(DOC) ? fs.readFileSync(DOC, "utf8") : "", next = spliceGenerated(t, BEGIN, END, manifest());
  if (next === null) { console.error(`--write-manifest: ${path.relative(ENGINE, DOC).split(path.sep).join("/")} has no generated block, or more than one (${BEGIN} … ${END})`); process.exit(1); }
  fs.writeFileSync(DOC, next); console.log(`wrote ${path.relative(ENGINE, DOC).split(path.sep).join("/")}'s suite table`); process.exit(0); }
if (argv.includes("--check-manifest")) { const d = manifestDrift(); console.log(d ?? "manifest: docs/contributing/GATE-MANIFEST.md matches run.ts"); process.exit(d ? 1 : 0); }
const laneArg = valueOf("--lane");
const only = argv.filter((a, i) => !a.startsWith("--") && !VALUED.includes(argv[i - 1]));
for (const n of only) if (!SUITES.some(([s]) => s === n)) { console.log(`protocol gate: no suite named "${n}" (bun test/gate/run.ts --manifest lists them)`); process.exit(2); }
if (laneArg && !["core", "main", "browser"].includes(laneArg)) { console.log(`protocol gate: no lane "${laneArg}" (core | main | browser)`); process.exit(2); }
const shardArg = valueOf("--shard"), shard = argv.includes("--shard") ? parseShard(shardArg) : null;
if (typeof shard === "string") { console.log(`protocol gate: ${shard}`); process.exit(2); }
if (shard && (only.length || laneArg)) { console.log("protocol gate: --shard takes no suite names or --lane (a shard is its whole bin)"); process.exit(2); }
// packed by THIS OS's times (suite-times.json has one table per OS); the merge recomputes the split with the receipts' OS
const times = shard ? loadTimes(process.platform) : {}, untimed = shard ? untimedIn(SUITES.map(([n]) => n), times).length : 0;
const bins = shard ? partition(SUITES.map(([n]) => n), times, shard.of) : [], assigned = shard ? bins[shard.index - 1] : [];
const selected = (name: string) => shard ? assigned.includes(name) : (!only.length || only.includes(name)) && (!laneArg || laneOf(name) === laneArg);
const partial = only.length > 0 || !!laneArg;   // a shard is not partial: it checks the manifest, and the merge checks coverage

// ---- preflight: the gate's own shape, then the runtimes. Any problem here stops the gate before a suite runs ----
const problems: string[] = [...SHAPE];
for (const [name, file] of SUITES) {
  const f = suitePath(file);
  if (!fs.existsSync(f)) { problems.push(`${name}: ${path.relative(ENGINE, f).split(path.sep).join("/")} does not exist`); continue; }
  if (laneOf(name) !== "browser") { const d = browserLauncher(f); if (d) problems.push(`${name} launches a Chromium (${path.relative(ENGINE, d).split(path.sep).join("/")}) but is not in the BROWSER lane`); }
}
if (!partial && !SHAPE.length) { const d = manifestDrift(); if (d) problems.push(d); }
// the siblings are mcpl's and captionbot's: refuse a consumer's copy that isn't the pin's build only when a selected suite
// reaches that package (C13: conformance, the kernel and the pins must run from this checkout alone, with nothing beside it)
const reaches = (file: string, pkg: string) => { const f = suitePath(file), b = path.basename(pkg); if (new RegExp(`[\\\\/]${b}[\\\\/]`).test(f)) return true;
  const imp = new RegExp(`(?:from|import\\(|import)\\s*["'\`][^"'\`]*\\b${b}/`); return [...localImports(f)].some((x) => imp.test(fs.readFileSync(x, "utf8"))); };
const reachesMcpl = (file: string) => reaches(file, "mcpl");
const needSiblings = SUITES.some(([n, file]) => selected(n) && reachesMcpl(file));
for (const c of CONSUMERS) if (SUITES.some(([n, file]) => selected(n) && reaches(file, c.pkg))) {
  if (c.at !== siblingAt(c.dir)) problems.push(`${c.pkg}/package.json takes ${c.name} from ${c.at}, not the gate's ${siblingAt(c.dir)}`);
  else if (c.build && builtCopy(c) !== c.commit) { const got = builtCopy(c);
    problems.push(`${c.pkg} imports ${c.name} ${got ? `built at ${got.slice(0, 12)}` : "unbuilt or missing"}, not the pinned ${c.commit.slice(0, 12)}: run \`bun test/gate/run.ts --siblings\`, which also installs ${c.pkg}/`); } }
for (const dir of ["", "client/", ...(needSiblings ? ["mcpl/"] : [])]) if (!fs.existsSync(ENGINE + dir + "node_modules")) problems.push(`${dir || "./"}node_modules is missing: run \`bun install --frozen-lockfile\` in ${dir || "the checkout root"}`);

console.log(`protocol gate @ ${ENGINE}`);
if (shard) console.log(`  shard     ${shard.index}/${shard.of}: ${assigned.length} of ${SUITES.length} suites, partition ${partitionHash(bins).slice(0, 12)}, packed by ${process.platform}'s times${untimed ? ` (${untimed} untimed suite(s) weigh ${DEFAULT_SECONDS} s; bun test/gate/shard.ts --fetch-times times the ones that have run green upstream)` : ""}`);
if (argv.includes("--plan") && !shard) { console.log("protocol gate: --plan goes with --shard I/N (it says what that shard would run)"); process.exit(2); }
if (shard && argv.includes("--plan")) { console.log(`  suites    ${assigned.join(" ")}`); process.exit(0); }   // the split, said and nothing run (shard-check P7 reads it)
const RUNTIMES: Record<string, { found: string | null; declared?: string; where?: string }> = {};   // for --receipt
const runtime = (label: string, found: string | null, want: string | undefined, rule: "major" | "min-major", extra = "") => {
  RUNTIMES[label] = { found, declared: want, where: extra || undefined };
  if (!want) { problems.push(`package.json engines has no "${label}"`); return; }
  if (!found) { problems.push(`${label}: not found${extra ? ` (${extra})` : ""}; declared ${want}`); console.log(`  ${label.padEnd(9)} NOT FOUND   declared ${want}`); return; }
  const f = verOf(found), w = verOf(want);
  const ok = rule === "major" ? f[0] === w[0] : f[0] >= w[0];
  const exact = f.slice(0, w.length).join(".") === w.join(".");
  console.log(`  ${label.padEnd(9)} ${found.padEnd(11)} declared ${want}${ok ? (exact ? "" : `  (note: not the tested ${w.join(".")}; ${rule === "major" ? "same major" : "same or newer major"}: accepted)`) : "  MISMATCH"}${extra ? `  ${extra}` : ""}`);
  if (!ok) problems.push(`${label} ${found} does not match the declared ${want} (${rule === "major" ? "major must match" : `major must be >= ${w[0]}`})`);
};
// PATH's separator and Windows' executable extensions (PATHEXT) differ by OS
const EXTS = process.platform === "win32" ? ["", ...(process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").map((e) => e.toLowerCase())] : [""];
const which = (cmd: string) => { if (cmd.includes("/") || cmd.includes("\\")) return fs.existsSync(cmd) ? cmd : null;
  for (const d of (process.env.PATH ?? process.env.Path ?? "").split(path.delimiter)) for (const x of EXTS) { const p = path.join(d || ".", cmd + x); try { fs.accessSync(p, process.platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK); return p; } catch {} } return null; };
console.log("runtimes (package.json engines):");
runtime("bun", Bun.version, ENGINES.bun, "major", process.execPath);
let PY: string | null = null;
if (SUITES.some(([n]) => selected(n) && NEEDS[n]?.startsWith("python3"))) {
  PY = which(process.env.PYTHON || "python3");
  // the imports the suites make (spec/conformance test_chain.py, chain.py, gov.py, ed25519/): a bare `import cryptography` passed an
  // install without ed25519, and conformance then failed with ModuleNotFoundError (tel0s 11-06)
  const probe = "import sys; print(sys.version.split()[0]); import cryptography; from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey; from cryptography.hazmat.primitives import serialization; print(cryptography.__version__)";
  const r = PY ? spawnSync(PY, ["-c", probe], { encoding: "utf8" }) : null;
  const [pv, cv] = (r?.stdout ?? "").trim().split("\n");
  runtime("python3", pv || null, ENGINES.python3, "major", PY ? `${PY}${cv ? `, cryptography ${cv}` : ""}` : "set PYTHON or put python3 on PATH");
  if (PY && pv && !cv && SUITES.some(([n]) => selected(n) && NEEDS[n] === "python3 + cryptography")) problems.push(`python3 at ${PY} can't import what the suites need from 'cryptography' (ed25519, serialization: pip install cryptography): ${(r?.stderr ?? "").trim().split("\n").at(-1)}`);
}
let CHROME: string | null = null;
if (SUITES.some(([n]) => selected(n) && laneOf(n) === "browser")) {
  CHROME = findChrome();
  if (CHROME && !fs.existsSync(CHROME)) CHROME = null;
  let v = CHROME && process.platform !== "win32" ? spawnSync(CHROME, ["--version"], { encoding: "utf8", timeout: 20000 }).stdout?.trim() ?? "" : "";
  // Chrome on Windows writes nothing to a console for --version; its version is in the executable's file properties
  // Chrome for Testing keeps a "<version>.manifest" beside the exe: read it before spawning anything (parallel probes outran the spawn timeouts)
  if (CHROME && !v && process.platform === "win32")
    v = fs.readdirSync(path.dirname(CHROME)).find((n) => /^\d+\.\d+\.\d+\.\d+\.manifest$/.test(n))?.replace(/\.manifest$/, "") ?? "";
  if (CHROME && !v && process.platform === "win32")
    v = spawnSync("powershell.exe", ["-NoProfile", "-Command", `(Get-Item -LiteralPath '${CHROME.replace(/'/g, "''")}').VersionInfo.ProductVersion`],
      { encoding: "utf8", timeout: 20000 }).stdout?.trim() ?? "";
  if (process.env.CHROME && !CHROME) problems.push(`CHROME=${process.env.CHROME} does not exist`);
  runtime("chromium", CHROME ? (v.match(/\d+\.\d+\.\d+\.\d+/)?.[0] ?? null) : null, ENGINES.chromium, "min-major",
    CHROME ? CHROME : "the browser lane is REQUIRED: set CHROME=/path/to/chrome (Chromium or Chrome for Testing), or `bunx playwright install chromium`");
  if (CHROME && !v) problems.push(`${CHROME} --version printed nothing: is it a Chromium?`);
}
let LIBRARY: string | null = null, LIBRARY_HEAD: string | null = null;
const METER_SUITES = new Set(["scale"]);
if (SUITES.some(([n]) => selected(n) && (laneOf(n) === "browser" || READS_LIBRARY.has(n)))) {
  const want = process.env.EIDOVERSE_DIR;
  const fix = `bun test/gate/run.ts --library <dir>, then EIDOVERSE_DIR=<dir>`;
  if (!want) problems.push(`the browser lane (and ${[...READS_LIBRARY].join(", ")}) needs the asset library: set EIDOVERSE_DIR (${fix})`);
  else if (!fs.existsSync(path.join(want, "eidoverse", "terrain.js"))) problems.push(`EIDOVERSE_DIR=${want} is not an eidoverse-video checkout (no eidoverse/terrain.js): ${fix}`);
  else {
    LIBRARY = path.resolve(want);
    const head = spawnSync("git", ["-C", LIBRARY, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout?.trim() ?? ""; LIBRARY_HEAD = head || null;
    console.log(`  library   ${head ? head.slice(0, 12) : "(not a git checkout)"}  pinned ${LIBRARY_PIN.slice(0, 12)}  ${LIBRARY}${head && head !== LIBRARY_PIN ? "  (note: not the pinned commit)" : ""}`);
  }
}
if (problems.length) {
  console.log(`\nprotocol gate: FAILED before any suite ran:`); for (const p of problems) console.log(`  - ${p}`);
  process.exit(1);
}

// ---- running a suite: its own process group, timeout, HOME/TMPDIR/scratch; the group killed when it ends ----
const GATE_TMP = fs.mkdtempSync(path.join(os.tmpdir(), "eido-gate-"));
// the gate names its own scratch, so CI uploads a failure's logs from where they are on every OS, instead of forcing a temp
// root to know the path (it can't on Windows). Long form: Windows' TEMP is an 8.3 path (C:\Users\RUNNER~1\…)
const SCRATCH_ROOT = (() => { try { return fs.realpathSync.native(GATE_TMP); } catch { return GATE_TMP; } })();
console.log(`  scratch   ${SCRATCH_ROOT}${process.env.PROTOCOL_KEEP ? " (kept: PROTOCOL_KEEP)" : " (removed at exit)"}`);
const scratchOut = valueOf("--scratch-out");
if (scratchOut) fs.appendFileSync(scratchOut, `scratch=${SCRATCH_ROOT.split(path.sep).join("/")}\n`);
let current: { pid: number; exitCode: number | null; signalCode: string | null } | null = null;
// server/procgroup.ts: a POSIX process group; on Windows the suite's job object (currentJob, below), and with no job the walk by parent ids
// the kill path never blocks (CI 10-21: a synchronous WMI query froze the gate for two hours on Windows, past every timer)
const killGroup = (pid: number, sig: NodeJS.Signals, o?: { exited?: boolean | (() => boolean) }) => killSuiteAsync(pid, sig, process.platform, o);
// Windows: the running suite's job object (procgroup.ts winJob), when one could be made: its kill is the job's, never a walk by process ids
let currentJob: WinJob | null = null;
// a suite that dies mid-test can leave a read-only dir behind (clientlog-test's unwritable case did): give every dir its write bit back, then remove
const unlock = (d: string) => { try { fs.chmodSync(d, 0o700); for (const e of fs.readdirSync(d, { withFileTypes: true })) if (e.isDirectory()) unlock(path.join(d, e.name)); } catch { /* gone */ } };
// once: a signal runs it, then its process.exit runs it again through "exit" (a second synchronous taskkill on Windows)
const cleanup = () => { const c = current; current = null; if (c && c.exitCode == null && c.signalCode == null) { if (currentJob) currentJob.kill(); else killSuiteAtExit(c.pid); } if (process.env.PROTOCOL_KEEP) return;
  try { fs.rmSync(GATE_TMP, { recursive: true, force: true }); } catch { unlock(GATE_TMP); try { fs.rmSync(GATE_TMP, { recursive: true, force: true }); } catch (e) { console.error(`[gate] couldn't remove ${GATE_TMP}: ${(e as Error).message}`); } } };
process.on("exit", cleanup);
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, () => { console.log(`\nprotocol gate: ${sig}: killing the running suite's process group`); cleanup(); process.exit(130); });

const OPT_TRACKED = (spawnSync("git", ["-C", ENGINE, "ls-files", "-z", "test/fixtures/props"], { encoding: "utf8" }).stdout ?? "").split("\0").filter(Boolean).map((f) => f.slice("test/fixtures/".length));
const PATH = `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? process.env.Path ?? "/usr/bin:/bin"}`;   // a nested `bun` is this bun
// files a suite leaves in the checkout fail it (a killed child skips its own cleanup on Windows: #260 review)
const untracked = () => new Set((spawnSync("git", ["-C", ENGINE, "ls-files", "--others", "--exclude-standard", "-z"], { encoding: "utf8" }).stdout ?? "").split("\0").filter(Boolean));
async function run(name: string, file: string): Promise<{ code: number | null; signal: string | null; out: string; lines: string[]; timedOut: boolean; leftovers: number; stuck?: boolean }> {
  const dir = fs.mkdtempSync(path.join(GATE_TMP, `${name}-`));
  for (const d of ["home", "library", "opt", "worlds", "patched"]) fs.mkdirSync(path.join(dir, d));
  // the asset store starts empty EXCEPT for the repo's prop fixtures (test/fixtures/props/, today ball.glb):
  // hermetic means no host cache, not hiding this checkout's own files
  for (const rel of OPT_TRACKED) { const to = path.join(dir, "opt", rel); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(path.join(ENGINE, "test/fixtures", rel), to); }
  // hermetic: nothing the suite reads by default lies outside this checkout and this dir (no ~, no ../eidoverse-video)
  const env: Record<string, string> = { ...inheritedEnv(process.env), PATH, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
    HOME: path.join(dir, "home"), TMPDIR: dir, PROTOCOL_SCRATCH: dir, EIDOVERSE_DIR: path.join(dir, "library"), OPT_DIR: path.join(dir, "opt"),
    RELAY_STATE_DIR: path.join(dir, "opt"),   // never the host's: an exported one may be a live server's restart state
    WORLDS_DIR: path.join(dir, "worlds"), PATCH_DIR: path.join(dir, "patched"), SKIP_OPT_SWEEP: "1" };
  if (process.platform === "win32") env.EIDO_SANDBOX ??= "inprocess";   // Windows runs scripts only on this opt-in (shared/protocol/sandbox.js winRefuses)
  if (PY) env.PYTHON = PY;
  if (CHROME) env.CHROME = CHROME;
  if (LIBRARY && (laneOf(name) === "browser" || READS_LIBRARY.has(name))) env.EIDOVERSE_DIR = LIBRARY;   // read-only use; every other suite keeps its empty library
  if (METER_SUITES.has(name)) delete env.EIDO_METER_SCALE; else env.EIDO_METER_SCALE = "10";
  const [script, ...args] = file.split(" ");
  let cmd = [process.execPath, suitePath(script), ...args];
  const lock = process.env.PROTOCOL_HEADLESS_LOCK, guard = process.env.PROTOCOL_PERF_GUARD;
  if (laneOf(name) === "browser" && lock && guard) cmd = ["flock", lock, "bash", guard, "-t", String(timeoutOf(name)), "--", ...cmd];
  // detached: a process group to kill on POSIX. Not on Windows: there it means no console, and every process the suite starts
  // then pays for one of its own (inplace 66 s attached, 131 s detached on one laptop, 11-05); its group there is the job made next (procgroup.ts winJob)
  const child = spawn(cmd[0], cmd.slice(1), { cwd: ENGINE, env, detached: process.platform !== "win32", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const job = process.platform === "win32" && child.pid ? winJob(child.pid, { killOnClose: true }) : null;   // null: the walk by parent ids from the suite's id, as before
  currentJob = job;
  if (!job && process.platform === "win32" && child.pid) console.log(`[gate] ${name}: could not create Windows job object; falling back to parent-PID cleanup`);
  current = child as unknown as { pid: number; exitCode: number | null; signalCode: string | null };
  let timedOut = false; const kept = outputKeeper(); const keep = (b: Buffer) => kept.add(b.toString());   // the tail, and every verdict line the cut dropped (suites.ts outputKeeper)
  child.stdout!.on("data", keep); child.stderr!.on("data", keep);
  const gone = () => child.exitCode != null || child.signalCode != null;
  const timer = setTimeout(() => { timedOut = true; if (job) return job.kill(); void killGroup(child.pid!, "SIGTERM", { exited: gone }); setTimeout(() => void killGroup(child.pid!, "SIGKILL", { exited: gone }), 5000).unref(); }, timeoutOf(name) * 1000);
  // the watchdog: a suite still alive a minute past its timeout (its kill didn't land) is left behind and named, never waited on
  let stuck = false; let watchdog: ReturnType<typeof setTimeout> | undefined;
  const [code, signal] = await new Promise<[number | null, string | null]>((res) => { child.on("exit", (c, s) => res([c, s])); child.on("error", (e) => { kept.add(`\nspawn failed: ${e.message}`); res([null, null]); });
    watchdog = setTimeout(() => { stuck = true; timedOut = true; res([null, null]); }, (timeoutOf(name) + 60) * 1000); });
  clearTimeout(timer); clearTimeout(watchdog);
  // anything the suite started and left running: on Windows what is in its job (whoever's parent has exited since), elsewhere its process group
  const left = !child.pid ? [] : job ? await stillRunning(() => job.members()) : await stillRunning(() => suiteMembersAsync(child.pid!), { ms: process.platform === "win32" ? 1000 : 0 }), leftovers = left.length;
  if (job) { job.kill(); job.close(); currentJob = current = null; }   // closed: nothing may reach for this handle again (a signal during the wait below, a stuck suite's up to 3 s, would have)
  else if (child.pid) await killGroup(child.pid, "SIGKILL", { exited: () => !stuck || gone() });
  await new Promise((r) => { if (child.stdout!.readableEnded) return r(null); child.stdout!.once("end", r); setTimeout(r, 3000); });   // the last output, once the group is gone
  current = null;
  if (!process.env.PROTOCOL_KEEP) fs.rmSync(dir, { recursive: true, force: true });
  return { code, signal, out: kept.record(), lines: kept.lines(), timedOut, leftovers, stuck };
}

// ---- the gate ----
const results: Result[] = []; const t0 = performance.now();
const order = ORDER;
let stopped = "";
for (const name of order) {
  if (!selected(name)) continue;
  const [, file, tail] = SUITES.find(([n]) => n === name)!; const lane = laneOf(name);
  if (stopped) { results.push({ name, lane, status: "skip", why: stopped, ms: 0, rowSkips: [], optional: [], leftovers: 0 }); continue; }
  const t = performance.now();
  if (process.env.CI) console.log(`-- start ${name} (${new Date().toISOString()})`);   // a hang between suites names itself (Windows CI 10-19 went silent for 80 min)
  const before = untracked();
  const r = await run(name, file);
  const residue = [...untracked()].filter((f) => !before.has(f));
  const set = residue.length ? setAside(ENGINE, residue, path.resolve(ENGINE, spawnSync("git", ["-C", ENGINE, "rev-parse", "--git-path", "gate-residue"], { encoding: "utf8" }).stdout.trim()), `${name}-`) : { dir: "", moved: [], failed: [] };
  const lines = r.lines;
  const fails = lines.filter((l) => /^\s*FAIL\b|✗/.test(l));   // the browser probes mark a failed check with ✗, not FAIL
  const rowSkips = lines.filter((l) => /^\s*SKIP\b/.test(l)).map((l) => l.trim());
  const optional = lines.filter((l) => /^\s*OPTIONAL\b/.test(l)).map((l) => l.trim());
  const ms = performance.now() - t;
  let status: Result["status"] = r.code === 0 ? "pass" : r.code === 77 ? "skip" : "fail";
  let why = r.stuck ? `timed out after ${timeoutOf(name)} s, and it wouldn't die: left behind after a minute more (its kill didn't land)` : r.timedOut ? `timed out after ${timeoutOf(name)} s (process group killed)` : r.code === 77 ? (rowSkips.at(-1) ?? lines.at(-1)) : r.code === 0 ? undefined : `exit ${r.code ?? r.signal}`;
  if (status === "pass" && rowSkips.length) { status = "skip"; why = `${rowSkips.length} check(s) skipped`; }
  if (r.timedOut) status = "fail";
  if (residue.length) { status = "fail";
    const where = [set.moved.length ? `${set.moved.length} moved to ${set.dir}` : "", set.failed.length ? `${set.failed.length} couldn't be moved and stayed: ${set.failed.slice(0, 5).join(", ")}` : ""].filter(Boolean).join("; ");
    why = `${why ? why + "; " : ""}left ${residue.length} file(s) in the checkout${where ? ` (${where})` : ""}: ${residue.slice(0, 5).join(", ")}`; }
  results.push({ name, lane, status, why, ms, rowSkips, optional, leftovers: r.leftovers, outSha256: createHash("sha256").update(r.out).digest("hex") });
  console.log(`\n== ${name} [${lane}] (${file}) ${status.toUpperCase()}${why ? ` (${why})` : ""} ${(ms / 1000).toFixed(1)} s${r.leftovers ? (r.stuck ? ` · ${r.leftovers} process(es) may still be running (the kill didn't land)` : ` · killed ${r.leftovers} leftover process(es)`) : ""}`);
  const evidence = failLines(lines); for (const l of evidence.slice(0, 60)) console.log(l);   // each FAIL with what it saw (10-23)
  for (const l of rowSkips.slice(0, 20)) console.log(l);
  // a suite that failed without one FAIL line crashed: its last line is the runtime's banner, so show enough to read the error (CI 10-21: six Windows reds read 'Bun v1.3.14' and nothing else)
  const crashed = status === "fail" && !fails.length && !r.timedOut;
  // a timed-out suite's last lines are where it stopped: show 40, labelled (CI run 42988218497: server-check at 200 s kept one line)
  if (r.timedOut) console.log(`[gate] ${name} timed out: its last ${Math.max(tail, 40)} lines of output before the kill:`);
  for (const l of lines.slice(-(crashed ? Math.max(tail, 30) : r.timedOut ? Math.max(tail, 40) : tail))) if (!evidence.includes(l) && !rowSkips.includes(l)) console.log(l);
  if (lane === "core" && status !== "pass") stopped = `not run: the core lane failed at ${name}`;
}

// ---- the tally ----
const count = (l: Lane | null, s: Result["status"]) => results.filter((r) => (!l || r.lane === l) && r.status === s).length;
console.log(`\n== protocol gate: tally (${((performance.now() - t0) / 1000).toFixed(0)} s)`);
for (const l of ["core", "main", "browser"] as Lane[]) if (results.some((r) => r.lane === l)) console.log(`  ${l.padEnd(8)} ${count(l, "pass")} passed, ${count(l, "fail")} failed, ${count(l, "skip")} skipped`);
console.log(`  total    ${count(null, "pass")} passed, ${count(null, "fail")} failed, ${count(null, "skip")} skipped (every lane is required: a skip fails the gate)`);
for (const r of results.filter((r) => r.status === "fail")) console.log(`  FAILED  ${r.name} [${r.lane}]: ${r.why}`);
for (const r of results.filter((r) => r.status === "skip")) { console.log(`  SKIPPED ${r.name} [${r.lane}]: ${r.why}`); for (const s of r.rowSkips) console.log(`          ${s}`); }
const optional = new Map<string, string>(); for (const r of results) for (const o of r.optional) { const k = o.match(/^OPTIONAL\s+(\S+?):/)?.[1] ?? o; if (!optional.has(k)) optional.set(k, o.replace(/^OPTIONAL\s+\S+?:\s*/, "")); }
if (!process.env.PROTOCOL_LAB) { const n = controlNote(); const k = n.match(/^OPTIONAL\s+(\S+?):/)?.[1]; if (k && !optional.has(k)) optional.set(k, n.replace(/^OPTIONAL\s+\S+?:\s*/, "")); }
console.log(`  optional, not run: ${optional.size}${optional.size ? "" : " (none)"}`); for (const [k, v] of optional) console.log(`          ${k}: ${v}`);
const left = results.reduce((a, r) => a + r.leftovers, 0); if (left) console.log(`  leftover processes killed with their suite's group: ${left}`);
const bad = count(null, "fail") + count(null, "skip");
const notRun = SUITES.filter(([n]) => !selected(n)).length;
console.log(`protocol gate: ${shard ? `SHARD ${shard.index}/${shard.of} ${bad ? "FAILED" : "PASS"} (${assigned.length} of ${SUITES.length} suites: the gate is all ${shard.of} shards, merged by test/gate/merge-receipts.ts)`
  : bad ? "FAILED" : partial ? `PARTIAL PASS (${notRun} suite(s) not selected: this is not the gate)` : "PASS"}`);
// --receipt <file>: a machine-readable record of THIS run at THIS head (review #260 rereview: "a durable exact-head gate
// receipt: environment/runtime identities, source head, pinned library head, tally, and log/artifact hash")
const receiptAt = valueOf("--receipt");
if (receiptAt) {
  const git = (a: string[]) => spawnSync("git", ["-C", ENGINE, ...a], { encoding: "utf8" }).stdout?.trim() ?? "";
  const suites = results.map(({ name, lane, status, why, ms, leftovers, outSha256 }) => ({ name, lane, status, why, ms: Math.round(ms), leftovers, outSha256 }));
  const receipt = {
    v: 1, verdict: bad ? "FAILED" : shard ? "SHARD" : partial ? "PARTIAL" : "PASS", head: git(["rev-parse", "HEAD"]),
    // a pull_request run checks out GitHub's merge commit: `head` is that, `prHead` the PR's own head, `mergeOf` HEAD's parents
    prHead: process.env.GATE_PR_HEAD || null, mergeOf: process.env.GATE_PR_HEAD ? git(["rev-list", "--parents", "-n", "1", "HEAD"]).split(" ").slice(1) : null, dirty: git(["status", "--porcelain"]) !== "",
    os: { platform: process.platform, release: os.release(), arch: process.arch }, runtimes: { ...RUNTIMES, bun: { ...RUNTIMES.bun, found: Bun.version } },
    library: LIBRARY ? { head: LIBRARY_HEAD, pinned: LIBRARY_PIN } : null, scratch: { dir: SCRATCH_ROOT, kept: !!process.env.PROTOCOL_KEEP }, seconds: Math.round((performance.now() - t0) / 1000),
    tally: Object.fromEntries((["core", "main", "browser"] as Lane[]).map((l) => [l, { pass: count(l, "pass"), fail: count(l, "fail"), skip: count(l, "skip") }])),
    notSelected: notRun, suites, optional: Object.fromEntries(optional),
    // one hash over every suite's outSha256 (outputKeeper's record: the verdict lines its cut dropped, then the tail), in run order
    logSha256: createHash("sha256").update(suites.map((x) => `${x.name}\t${x.outSha256 ?? ""}`).join("\n")).digest("hex"),
    ...(shard ? { shard: { index: shard.index, of: shard.of, hash: partitionHash(bins), assigned } } : {}),
  };
  fs.writeFileSync(receiptAt, JSON.stringify(receipt, null, 1) + "\n");
  console.log(`receipt: ${receiptAt} (head ${receipt.head.slice(0, 12)}${receipt.dirty ? ", DIRTY tree" : ""}, ${receipt.verdict})`);
}
process.exit(bad ? 1 : 0);
