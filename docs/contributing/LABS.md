# Labs: reproducing an owner's report in a copy of their world

`test/labs/` holds what the gate does not run, and this page lists every file in it. There are five kinds:
an owner's report reproduced in a copy of their world (this section and the method below), the full matrices of
gated XR smoke passes, mutation suites too slow for the gate, manual checks that need what a gate host lacks, and
tools. The matrices, the mutation suites and the manual checks print pass/fail rows like a gated suite; the reproductions and the tools are for the person running them.

A *reproduction* is a one-file script that copies a real world, drives the client or the authority
to the moment an owner described, and renders or measures it. They are how the gym reports of
2026-10-10/11 were answered (hierarchy rows that could not be reached, a name that refused every act,
a held crate drawn in the wrong place, a stack that settled late). The gym is a world on the Anima Labs server where Rabscuttle tests the engine by hand. Reproductions are not tests: one is keyed
to one world's entities and one day's question, and it rots when the world changes. The method is
what lasts; most of the files were cut on 2026-10-15 (`git show --stat e414ab3d` lists them);
`test/labs/palm-frame.lab.ts` and `test/labs/world-settings.lab.ts` stay as examples.

## The method
1. **Copy the world, never lab the live one.** `mkdir -p /tmp/lab && cp -r worlds/<name> /tmp/lab/` and
   serve the copy on its own port with its own `OPT_DIR` too, since uploads and the relay-incarnation file live there
   (`cp -r assets/opt /tmp/lab-opt`, then `WORLDS_DIR=/tmp/lab OPT_DIR=/tmp/lab-opt PORT=<port> bun server/server.ts`). A lab that writes is writing to a copy.
2. **Reproduce the report in the owner's words.** Put their sentence, dated, in the lab's commit message and pull request. The lab
   does exactly what they did — the same menu, the same row, the same thing — before it measures anything.
3. **Measure, then look.** Print the numbers the question is about (where was it drawn vs where it is; how
   many ms between the act and the settle), AND render a frame to a file and open it. A number without the
   picture has been wrong here more than once.
4. **Turn the finding into a gate row.** Once the mechanism is named, the test belongs in a suite under
   `test/gate/run.ts` (`client` for the client, `authority` for the authority, `scale` for budgets: `test/protocol/<name>-check.ts`),
   red before the fix and green after. The lab is then done and can go.

## A runnable example
`tools/surface-parity.ts` (see `SURFACE-PARITY.md`) is the lab-shaped tool that became a harness: it copies
a world, opens it in two client trees, and diffs the pixels. Start a new lab from its world-copy and
headless-browser scaffolding rather than from scratch.

## The shader budget lab

`test/labs/shader-budget.lab.mjs` drives the real client on headless Chromium's WebGL 2 (SwiftShader) and counts every
`shaderSource`, `compileShader` and `linkProgram` call. It is not gated; the gated rows are
`test/client/shader-budget-test.mjs` and `test/server/shader-refused-test.ts`. It has three arms:

- `plain`: the world's `capacity.shaderKB` is set to 50. A lit thing, a thing sharing its material and an
  `antra/instances` thing are refused and drawn plain. The chip and the flight recorder say so.
- `recovery`: a raised world limit, and the next boot after a marked or an unmarked context loss.
- `sky`: the default limit with clouds `medium`. The cloud programs are refused, never compiled, the sky falls to
  cloudless and paints, and the ordinary-material headroom pin is checked.

```sh
bun test/labs/shader-budget.lab.mjs                        # plain and recovery, about a minute on Linux
SB_ARMS=sky bun test/labs/shader-budget.lab.mjs            # the sky, about two minutes
SB_ARMS=sky bun test/labs/shader-budget.lab.mjs --mutate-no-fall   # the sky's responder removed: its rows go red
```

Run it under a memory guard: headless Chromium renders on the CPU. A host whose Chromium has no WebGL 2 context marks
every row n/a.

## The XR labs: full matrices of gated smoke passes

Headless XR runs at a few frames a second, so a whole XR matrix costs minutes. The gate runs a smoke pass of each probe
(nissa's per-probe budget, 12-02), and these labs run the rest. They come in three shapes. xr-pointer's and
xr-quad-colour's run the gated file itself with `LAB_FULL=1`, and xr-lifecycle's and xr-quad-softswap's with `--full`,
smoke rows included, so they cannot drift from it.
xr-plate-card's and xr-headset-entry's are files of their own with the whole matrix, the gated rows' counterparts too:
a change to one of those gated rows is made in the lab as well. xr-confirm's holds only what its gated probe leaves out.
Run one by hand when its area changes:

- `test/labs/xr-pointer.lab.mjs` runs `test/client/xr-pointer-probe.mjs` with `LAB_FULL=1`: 'always', never's
  no-beam matrix (on nothing and on a panel; the gate keeps its click row), the surface dot, smoothing, stickiness,
  nameplates, one hand alone, a hand dropped while carrying, the setting across a reload.
- `test/labs/xr-plate-card.lab.mjs` is the VR laser's hover card, every row: the delay, off the pill, the left hand,
  the head, a panel's claim, a wall's occlusion, leaving VR. The gate's part is xr-pointer's rows C.
- `test/labs/xr-confirm.lab.mjs` is the rest of xr-confirm's matrix: the house's questions answered in the headset and
  the consent edges (S1–S5). The gate's part is `test/client/xr-confirm-probe.mjs`.
- `test/labs/xr-headset-entry.lab.mjs` is the whole matrix of the Windows Chrome headset entry (classic layer, no pose,
  the toast), one page per case. The gate's part is `test/client/xr-headset-entry-probe.mjs`.
- `test/labs/xr-quad-colour.lab.mjs` runs `test/client/xr-quad-colour-probe.mjs` with `LAB_FULL=1`: the output pass
  at exposure 0.7, the `?canvasquads` fallback, a head-locked plate, a bright scene behind the panels and the dial's
  thumb, reset to defaults, the low and high grades, Settings › VR's sliders.
- `test/labs/xr-lifecycle.lab.mjs` runs `test/client/xr-lifecycle-probe.mjs` with `--full`: every row, re-entry
  included.
- `test/labs/xr-quad-soft-swap.lab.mjs` runs `test/client/xr-quad-soft-swap-probe.mjs` with `--full`: every row, the
  ring's show-all rows included.

```sh
BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/labs/xr-pointer.lab.mjs
```

## The video lab: the full pass of a gated smoke pass

The gate runs video-probe's smoke pass on Linux only (`// gate: os=linux`, #499): one browser plays a real stream from
a real mediamtx appliance, look says live, the audio track is wired, and taking the screen down closes the session.
`test/labs/video-full.lab.ts` runs the same file with `LAB_FULL=1`: those rows, then the publisher stopping (the screen
leaves `playing`, look says offline) and restarting (it plays again on its own). Run it on any OS, with `mediamtx` and
`ffmpeg` on PATH, when `client/lib/realize/videos.js`, `server/video-sources.ts`, `deploy/projector/` or the mediamtx pin
changes. The client's logic (the screen cap, pacing, refusals, the stall and backoff, the gain) is
`test/client/videos-test.mjs`, and the broker's is video-check and video-join-check, all gated on every OS.

```sh
BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/labs/video-full.lab.ts
```

## Mutation suites

Two suites prove their tests by mutation: each removes one seam in a copy of the tree (or in memory) and checks that
the row it names goes red. Every mutant is detected, but they take minutes, so they run by hand when their area
changes. Their anchors stay checked by the gate's `mutant-anchors-check`, so a moved line can't kill a mutant unseen.

- `test/labs/mod-server-mutants.lab.ts` is the server half of roles and moderation: each mutant runs all of
  identity-check (about 15 min at load ~40). Run it when server/ moderation, access or account-age code changes.
- `test/labs/body-state-mutation.lab.ts` covers the seams body-state-test and effective-test's seated-size rows rely
  on (about 140 s per OS). Run it when mcpl/body-state.ts, the agent's pose wire or effective-test changes.

## Manual checks

Five checks need things that a gate host lacks (or take too long for one), so they live in `test/labs/` and someone runs them by hand.

- `test/labs/sfu-browser.lab.mjs` sends two real Chromium bodies through the SFU. A pass on localhost proves nothing
  about WebRTC, as its header explains. Point it at a running `VOICE_TRANSPORT=sfu` server with `BASE=<url> KEY=<token>`.
- `test/labs/water-gpu.lab.ts` draws the water optics on WebGPU and on WebGL in Chrome itself. It needs a running water
  preview at `WATER_PREVIEW_URL` (see tools/water/README.md), because a headless shell has no WebGPU device.
- `test/labs/level-underwater.lab.ts` dives below a world's water level on both backends, using the same water
  preview. It checks the underwater state, the dry pocket, the fog, and that a reset clears the level. Its harness is stale: it folds v1
  verbs through `st.foldLive`, which the client no longer has. Port its four `foldLive` calls and its `fold()` helper
  to `applyView` before running it.
- `test/labs/roaming-renderer.lab.ts` sends a roaming renderer from a lobby world to an agent's world and screenshots
  it once the world is realized, in a real browser. It needs a GPU, so a GPU-less host fails it at the first
  screenshot (docs/operator/REMOTE-SCREENSHOTS.md). The broker and the watchdog's verdict are gated (screenshots,
  render-health).
- `test/labs/world-hop-memory.lab.mjs` hops a real headless browser 20 times in place between two populated worlds and
  records `renderer.info.memory` (`geometries`, `textures`, `total`), `protoStats`, DOM nodes, and JS heap at hops 0,
  1, 5, 10, 15, and 20 to check for leaks across in-place world switches.
- `test/labs/win-tree-kill.lab.ts` (Windows) asks whether `taskkill /T` kills a stranger: an old process whose dead parent's id
  a new process now has. It gets Windows to reuse such an id, which takes about 15 s and some 25,000 short threads. Run it on a
  Windows version nobody has tried, or when `killSuite` in `server/proc-group.ts` is doubted. Windows 10 (19045) and 11 (26300) spared it.

## Tools and repros

Scripts a person runs to look, measure or set something up. Some print pass/fail rows (mesh-wrap-once, the surface
matrix, particles-shots), for the person running them; none of them is the gate's verdict. Each one's header says how.

- `test/labs/mesh-wrap-once.lab.mjs` boots a real client with the toolkit sky and reads program sizes, to see that a
  mesh component's part is dressed once (the gate's guard: two rows in `test/client/shadow-fade-test.mjs`). Run it when
  the material factory or the toolkit's sweeps change.
- `test/labs/mini-sfu-repro.mjs` is a minimal werift ↔ Chromium negotiation repro, no world code
  (`docs/research/sfu-client-negotiation.md`): `bun test/labs/mini-sfu-repro.mjs`.
- `test/labs/surface-matrix-owned.ts` runs `test/labs/surface-test.py`, the server's surface matrix over a WebSocket, against
  a server it starts and owns (scratch worlds, its own token): `bun test/labs/surface-matrix-owned.ts`. Never point
  surface-test.py at a lived-in port.
- `test/labs/particles-shots.ts` photographs every Essentials particle effect against a night sky, so a particle change
  can be compared by eye: `MODE=before|after bun test/labs/particles-shots.ts` writes `notes/particle-shots/<MODE>/`.
  `SHOTS=<dir>` writes to that dir instead, whatever MODE says, so give a before and an after run a dir each.
- `test/labs/rag-tune.mjs` sweeps the verlet ragdoll's tuning over the rigs in `assets/opt`
  (`bun test/labs/rag-tune.mjs [current|rigs]`); `test/labs/rag-pose-audit.mjs` reports the pose a settled verlet body
  takes, in anatomical angles (`bun test/labs/rag-pose-audit.mjs [--peak]`).
- `test/labs/structure-demo.ts` authors a demo griddled house into a world over a real WebSocket connection:
  `WORLD_URL=ws://localhost:<port>/ws JOIN_TOKEN=<key> bun test/labs/structure-demo.ts [world]`.
- `test/labs/sky.ts` is an operator tool: it sets a world's time of day and clouds through a `sky` request to the world server, as its
  owner (`bun test/labs/sky.ts <world> <hours> [clouds]`). It WRITES to the world it points at; its default socket is
  :8940, so set `EW_URL` to a copy unless you mean to change that world.

`test/gate/hygiene-check.ts` holds this page to the folder: every file in `test/labs/` is named here.
