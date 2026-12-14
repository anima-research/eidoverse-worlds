# The test gate

`test/gate/run.ts` is the test gate (its output and its CI workflow say `protocol gate`). It runs every protocol suite in its own process, in three lanes, and it
passes only when every suite passed and none was skipped. This file describes what the gate needs and how it reports.
The suite table at the bottom is generated from `run.ts` (`--manifest`), and the gate refuses to start when the two
disagree, so the table can't drift. It has one row per suite and no row numbers or totals, so a PR that adds a suite
changes only that suite's row.

## Running it

```sh
bun install --frozen-lockfile                 # in the checkout root and in client/ (mcpl/ needs .siblings/: --siblings installs it)
bun test/gate/run.ts --siblings          # clones/pins agent-framework, mcpl-core-ts and voice-kit in .siblings/ (gitignored; never a working copy beside the checkout), builds them, and installs mcpl/ and services/captionbot/, whose file: deps point there (the preflight refuses a copy that isn't the pin's build)
CHROME=/path/to/chrome EIDOVERSE_DIR=/path/to/eidoverse-video bun test/gate/run.ts    # or: bun run test:protocol
```

`.siblings/` is named by `mcpl/package.json` and `mcpl/bun.lock`, `services/captionbot/package.json` and its
`bun.lock`, `test/gate/run.ts` and `deploy/deploy-vps.sh`; moving it means changing all of them and re-locking in one step.

Exit 0 from the full run means the gate passed; from a run of named suites, a `--lane` or one `--shard` it means only that part passed
(the last line says PARTIAL PASS or SHARD). Exit 1 means a suite failed, a suite or a check was skipped, or the preflight found a
problem (it lists each one). Exit 2 means a bad argument.

Other forms, none of which is the gate:

| command | what it does |
|---|---|
| `bun test/gate/run.ts hostile phys` | runs only the named suites; the end says `PARTIAL PASS … this is not the gate` |
| `bun test/gate/run.ts --lane core` | runs one lane (`core`, `main` or `browser`), also reported as partial |
| `bun test/gate/run.ts --manifest` | prints the suite table below |
| `bun test/gate/run.ts --check-manifest` | exits 1 when this file's table isn't what `--manifest` prints |
| `bun test/gate/run.ts --write-manifest` | rewrites the table below with what `--manifest` prints |

## Runtimes

Runtime versions are declared in one place, `package.json` `"engines"`. Before any suite runs, the gate prints the
version it found of each runtime next to the declared one.

| runtime | declared | rule | where the gate finds it |
|---|---|---|---|
| bun | 1.4.4 | same major (any 1.x); a different minor or patch is printed as a note | the bun running the gate (`process.execPath`). Every nested `bun` a suite spawns is that same binary: its directory goes first on the children's PATH |
| python3 | 3.12, with `cryptography` | same major; the `cryptography` module must import | `PYTHON`, else `python3` on PATH. `conformance` and `simckpt` need `cryptography`; `freeze`, `pretrans` and `migrate-identities` need python3 (`NEEDS` in `test/gate/run.ts`) |
| chromium | 151 | this major or newer (playwright 1.62 ships 151; this box tests with Chrome for Testing 153) | `CHROME`, else playwright's own build, else `/usr/bin/google-chrome`, `/usr/bin/chromium`, `/usr/bin/chromium-browser` |
| node or deno | any | the gate runs on bun; `simmath` runs its digest under a second engine and fails with neither | `node` and `deno` on PATH (each one found is run) |

When the browser lane is selected and no Chromium is found, the gate fails before running anything. The message is:

```
chromium  NOT FOUND   declared 151 (…)
protocol gate: FAILED before any suite ran:
  - chromium: not found (the browser lane is REQUIRED: set CHROME=/path/to/chrome (Chromium or Chrome for Testing), or `bunx playwright install chromium`); declared 151 (…)
```

The preflight also fails, naming what to fix, when:

- `CHROME` names a file that doesn't exist;
- any `node_modules` (root, `client/`, `mcpl/`) is missing;
- a suite launches a Chromium but isn't in the browser lane. The gate reads each suite and the local modules it imports
  for `scratchBench(`, `browserBench(`, playwright, puppeteer, `chromium.launch`, `--remote-debugging-port`, or the
  marker comment `gate: launches a browser`;
- this file's table has drifted from `run.ts`.

## Lanes

Every lane is required. They run in this order:

1. **core** covers the pins, transactions and security: the spec and hygiene checks (`kernel`, `trig`, `laws`,
   `engine`, `normative`, `gov-reserved`, `diffcheck`, `hygiene`, `procgroup`), `nov1`, `vocab`, `authority` (which holds the
   storage and durability rows), `access`, `identity`, `scars`, `reset-race`, `txn` (every request ends committed,
   rolled-back or ambiguous; one request capability rechecked at both await-to-commit seams) and `txn-mutants` (each
   `txn` row turns red under its mutation). It runs first, and the first failure or skip stops the gate.
   Every later suite is then reported as skipped, with "the core lane failed at …" as the reason.
2. **main** is every other suite that needs no browser.
3. **browser** is every suite that drives a headless Chromium. They run one at a time. Inside `client-tools`, the
   test files that launch a browser also run one at a time, so the gate never has two Chromiums open.

A sharded run (`--shard`, as CI runs it) keeps this order and these rules inside each shard only: shards run at once, and
a core failure stops only its own shard.

## Isolation, timeouts, cleanup

The gate creates a temp dir under the host's `TMPDIR`, and each suite gets a fresh directory inside it. Each suite runs
as its own process group, with this environment:

| variable | value | why |
|---|---|---|
| `HOME` | `<suite dir>/home` (empty) | nothing in `~` is read: no playwright cache, no `~/eido`, no dotfiles |
| `TMPDIR`, `PROTOCOL_SCRATCH` | `<suite dir>` | every `mkdtemp`, scratch world, sandbox FIFO and Chromium profile lands here |
| `EIDOVERSE_DIR` | `<suite dir>/library` (empty) for core and main; **the browser lane requires it** | the asset library is a separate public repo, `SkyeShark/eidoverse-video`, pinned at `9acc1528b2febac11338107645ef500a95985ca5`. Set `EIDOVERSE_DIR` to a checkout of it; without one the gate fails before any suite runs, naming the clone command. Only browser suites, `knockdown` (its ragdoll needs a real rig), `body-runtime`, `scale` (I4 walks two of its GLBs), `poseclip-parity` (two of its bodies and its posture clips), `held-pose-parity` and `body-state-rigs` (its avatars), `modclose-support` (support boxes from its GLBs), `seat-lifecycle` (two avatars and the sitting clip) and `sky-engine-contract` (it runs the real sky engine beside the sky suites' fake) see it, read-only (run.ts `READS_LIBRARY`), and those nine need it set too |
| `OPT_DIR`, `WORLDS_DIR`, `PATCH_DIR` | `<suite dir>/{opt,worlds,patched}`; `opt` is seeded with the files git tracks under `test/fixtures/props/` (today `ball.glb`, served as `props/ball.glb`) | nothing writes into the checkout's `assets/opt`, `worlds/` or `patched/`; no host cache is visible, but the repo's own committed fixtures are |
| `PATH` | the gate's bun directory, then the host's PATH | a nested `bun` is the declared bun |
| `BUN_RUNTIME_TRANSPILER_CACHE_PATH` | `0` | a cached transpile once hid a stale module |
| `SKIP_OPT_SWEEP` | `1` | no boot-time re-encoding of the store |
| `PYTHON`, `CHROME` | the binaries the preflight checked | the suites use what the gate verified |

Each suite gets a timeout of 5× its expected runtime (the table below), and never less than 180 s. When a suite times
out, the gate sends SIGTERM to the whole group, waits 5 s, then sends SIGKILL. When a suite exits, the gate SIGKILLs
whatever is left in its group: a server, a sandbox process or a Chromium the suite left running. The count shows on
the suite's line as `killed N leftover process(es)` and again in the tally. The suite's directory is then removed.
Ctrl-C, SIGTERM or SIGHUP to the gate kills the running suite's group and removes the gate's temp dir.
`PROTOCOL_TIMEOUT_SCALE=<factor>` multiplies every timeout, for a very slow host (`2`) or to watch the kill work
(`0.01`).
`PROTOCOL_KEEP=1` keeps the temp dir so you can read it.

Every fixture the gate needs is in the repo:

- `test/fixtures/v1-worlds/*`: old-format logs, with `folded.json` holding the reference fold of each. The sweep reads them,
  and so does the oracle, which uses each `folded.json` as the snapshot.
- `test/fixtures/v1-worlds/01-build/log.jsonl`: the first-protocol world that refusedjoin refuses.
- `test/fixtures/claude_suit-rig.json`: the skeleton reach-order uses. `test/fixtures/rig-fixture.mjs` writes it from the VRM
  and records the VRM's sha256.
- `test/fixtures/dims-1024x512.jpg`: the JPEG header for the decompression-bomb row (batch2 P6).
- `test/fixtures/v1-commons-shape.jsonl`: the governance lines of the Commons (the shared public world on the Anima Labs server), for roles T2.

## How results are reported

What a suite prints, and how the gate counts it:

| suite output | the gate counts it as |
|---|---|
| exit 0 | passed |
| exit 77 | **skipped** (the whole suite); the reason is its last `SKIP` line |
| a line `SKIP <name>: <why>` | **skipped** (one check): the suite counts as skipped even when it exits 0 |
| a line `FAIL …` or `✗ …` | the failed check, echoed under the suite |
| a line `OPTIONAL <name>: <why>` | an optional extension that didn't run. It is counted and listed, never a failure |
| any other exit, or a timeout | failed |

A skip fails the gate, because every lane is required. A check that depends on host data should carry a fixture and
print an `OPTIONAL` line for the host-data version. The optional extensions today:

| name | what is missing | turn it on with |
|---|---|---|
| `control-arm` | the protocol lab's pre-fix door and fold (each attack is shown to be an attack) | `PROTOCOL_LAB=<protocol lab checkout>` |
| `sweep-local-worlds` | the translators against a host's own world logs, on top of `test/fixtures/v1-worlds` and `spec/fixtures/replay` | `PROTOCOL_WORLDS=<dir>[:<dir>…]` |
| `oracle-host-worlds` | the snapshot oracle against a host's old worlds (`log.jsonl` + `snapshot.json`) | `ORACLE_WORLDS` or `PROTOCOL_WORLDS` |
| `ep3-real-commons` | directory EP3 (an epoch entered after thousands of instant-fold entries) on the real Commons log instead of its synthetic 3000-entry copy | `PROTOCOL_COMMONS=<commons-0927 log.jsonl>` and `PROTOCOL_COMMONS_LIBRARY=<its library>` |

Other host-only inputs: `V1_COMMONS=<a v1 Commons log>` runs roles T2 against a real Commons log instead of its
fixture, and `V1_LOG=<a v1 log>` does the same for refusedjoin.

The run ends with a tally:

```
== protocol gate: tally (N s)
  core     7 passed, 0 failed, 0 skipped
  main     90 passed, 0 failed, 0 skipped
  browser  10 passed, 0 failed, 0 skipped
  total    107 passed, 0 failed, 0 skipped (every lane is required: a skip fails the gate)
  optional, not run: 3
          control-arm: …
protocol gate: PASS
```

On a host with its own guards (a flock that keeps headless Chromes one at a time, a memory guard), set
`PROTOCOL_HEADLESS_LOCK=<lock file>` and `PROTOCOL_PERF_GUARD=<script>`. Each browser suite then runs as
`flock <lock> bash <script> -t <timeout> -- bun <suite>`. Neither is needed anywhere else.

## Operating systems and receipts

The gate is meant to run the same on **Linux, macOS and Windows**. A suite's leftover processes are found and killed per
OS (`server/procgroup.ts`: `/proc` on Linux, `ps` on macOS, the suite's job object on Windows), and PATH is searched
with the OS's own separator. The script sandbox tells a starved process from a stuck script with `/proc` CPU time on
Linux and, where there is no `/proc`, by whether the process ever took the job (scripts-check I8 and I8n).

`.github/workflows/protocol-gate.yml` runs the whole gate on all three OSes on every PR and on pushes to `main` and
the protocol PR's own branch, and each run uploads a receipt (`--receipt <file>`): the head (on a pull_request run, GitHub's merge of the PR
into its base), whether the tree was dirty, OS, runtimes, the asset library's head, every suite's result and a hash of its
output, and one hash over all of them; on a pull_request run, also the PR's own head (`prHead`) and the merge's parents
(`mergeOf`), in each shard's receipt and in the merged `gate-receipt-<os>.json`. That receipt, not a sentence in a PR
comment, is the evidence of a pass.

The macOS and Windows paths were first written on Linux (the macOS process path against `ps`, the Windows tree walk on
fixed tables, the no-`/proc` sandbox path by switching the reading off). They now run for real in that workflow, so its
macOS and Windows jobs, not a Linux run, are the evidence for them.

## Suites

The rows are in run order. Core rows come first and follow `CORE`. Main rows come next, then browser rows, each in `SUITES`
order (see "Lanes"). If two PRs add rows next to each other in the table, they still conflict here. To resolve it, run
`bun test/gate/run.ts --write-manifest`. The tally at the end of a run reports each lane's passes, failures and skips.

The gate refuses a name that `SUITES`, `CORE` or `BROWSER` lists twice. So do `--manifest`, `--write-manifest` and
`--check-manifest`. After you add or change a suite, run `bun test/gate/run.ts --write-manifest` to regenerate the table.
Don't edit it by hand.

The expected times come from the reference host (WSL2, 16 threads, 7 GB, 2026-10-18), with one suite running at a
time.

A newly gated suite should take about 30–60 s at most; over that, fold it into an existing suite, slim it, or cut what
doesn't pay for its time (nissa, 2026-12-02).

<!-- BEGIN GENERATED: bun test/gate/run.ts --manifest -->
| suite | lane | file | needs | expected | timeout |
|---|---|---|---|---|---|
| kernel | core | `test/protocol/kernel-check.ts` | bun | 0.5 s | 180 s |
| trig | core | `test/protocol/trig-check.ts` | bun | 0.2 s | 180 s |
| laws | core | `test/protocol/laws-check.ts` | bun | 0.3 s | 180 s |
| engine | core | `test/protocol/engine-check.ts` | bun | 0.6 s | 180 s |
| normative | core | `test/protocol/normative-check.ts` | bun | 0.2 s | 180 s |
| gov-reserved | core | `test/protocol/gov-reserved-check.ts` | bun | ? | 300 s |
| diffcheck | core | `test/gate/diffcheck.ts` | bun | ? | 300 s |
| hygiene | core | `test/gate/hygiene-check.ts` | bun | 0.4 s | 180 s |
| procgroup | core | `test/protocol/procgroup-check.ts` | bun | ? | 300 s |
| nov1 | core | `test/protocol/nov1-check.ts` | bun | 0.7 s | 180 s |
| vocab | core | `test/protocol/vocab-check.ts` | bun | 3.5 s | 180 s |
| authority | core | `test/protocol/authority-check.ts` | bun | 9 s | 180 s |
| access | core | `test/protocol/access-check.ts` | bun | 8.3 s | 180 s |
| identity | core | `test/protocol/identity-check.ts` | bun | 42 s | 210 s |
| scars | core | `test/protocol/scars-check.ts` | bun | 1 s | 180 s |
| reset-race | core | `test/protocol/reset-race-check.ts` | bun | 0.4 s | 180 s |
| txn | core | `test/protocol/txn-check.ts` | bun | 0.8 s | 180 s |
| txn-mutants | core | `test/protocol/txn-check.ts --mutants` | bun | 11 s | 180 s |
| simmath | main | `test/shared/simmath-test.ts` | bun | 1 s | 180 s |
| freeze | main | `test/protocol/freeze-check.ts` | python3 | ? | 300 s |
| stub-guard | main | `test/harness/stub-test.ts` | bun | ? | 300 s |
| mv-module | main | `test/gate/mv-module-test.ts` | bun | ? | 300 s |
| paths | main | `test/gate/paths-check.ts` | bun | 0.3 s | 180 s |
| body-state-bundle | main | `test/mcpl/body-state-bundle-test.ts` | bun | 0.2 s | 180 s |
| run-client-settle | main | `test/protocol/run-client-settle-check.ts` | bun | ? | 300 s |
| shard | main | `test/protocol/shard-check.ts` | bun | 1 s | 180 s |
| vocab-fixtures | main | `test/protocol/vocab-fixtures-check.ts` | bun | ? | 300 s |
| nonumber | main | `test/protocol/nonumber-check.ts` | bun | 1.4 s | 180 s |
| determinism | main | `test/protocol/determinism-check.ts` | bun | 0.1 s | 180 s |
| hostile | main | `test/protocol/hostile-check.ts` | bun | 0.3 s | 180 s |
| attack | main | `test/protocol/attack-check.ts` | bun | 1.5 s | 180 s |
| libfile | main | `test/protocol/libfile-check.ts` | bun | 0.1 s | 180 s |
| library-decode | main | `test/server/library-decode-test.ts` | bun | 2.6 s | 180 s |
| idle-stall | main | `test/server/idle-stall-test.ts` | bun | 22.8 s | 180 s |
| join-canary | main | `test/server/join-canary-test.ts` | bun | ? | 300 s |
| fetchbytes | main | `test/client/fetchbytes-test.mjs` | bun | 0.5 s | 180 s |
| vrm-license | main | `test/client/vrm-license-test.mjs` | bun | 0.5 s | 180 s |
| variant-status | main | `test/server/variant-status-test.ts` | bun | 0.2 s | 180 s |
| optimize-pump | main | `test/server/optimize-pump-test.ts` | bun | 11.5 s | 180 s |
| rebuild | main | `test/server/rebuild-test.ts` | bun | 1 s | 180 s |
| ktx2-tf-purge | main | `test/server/ktx2-tf-purge-test.ts` | bun | 0.3 s | 180 s |
| image-lie | main | `test/server/image-lie-test.ts` | bun | 0.2 s | 180 s |
| glbperf-file | main | `test/server/glbperf-file-test.ts` | bun | 0.3 s | 180 s |
| gaps | main | `test/protocol/gaps-check.ts` | bun | 5.6 s | 180 s |
| phys | main | `test/protocol/phys-check.ts` | bun | 3.9 s | 180 s |
| physlive | main | `test/protocol/physlive-check.ts` | bun | 1.2 s | 180 s |
| siminputs | main | `test/protocol/siminputs-check.ts` | bun | ? | 300 s |
| phystick | main | `test/protocol/phystick-check.ts` | bun | 5.7 s | 180 s |
| sclock | main | `test/protocol/sclock-check.ts` | bun | 2.8 s | 180 s |
| server-clock | main | `test/client/server-clock-test.ts` | bun | 1.5 s | 180 s |
| tick | main | `test/server/tick-test.ts` | bun | 1 s | 180 s |
| agent-tokens-reload | main | `test/server/agent-tokens-reload-test.ts` | bun | ? | 300 s |
| server-clock-readers | main | `test/client/server-clock-readers-test.ts` | bun | 0.2 s | 180 s |
| physseeds | main | `test/protocol/physseeds-check.ts` | bun | 2.1 s | 180 s |
| eidosim | main | `test/protocol/eidosim-check.ts` | bun | 12 s | 180 s |
| eidosim-live | main | `test/protocol/eidosim-live-check.ts` | bun | 1.5 s | 180 s |
| mover | main | `test/protocol/mover-check.ts` | bun | 4.5 s | 180 s |
| zone-water | main | `test/protocol/zone-water-check.ts` | bun | 0.6 s | 180 s |
| water-lifecycle | main | `test/mcpl/water-lifecycle-test.ts` | bun | 1.8 s | 180 s |
| waterkind | main | `test/shared/waterkind-test.ts` | bun | 0.5 s | 180 s |
| buoyancy | main | `test/shared/buoyancy-test.ts` | bun | 0.2 s | 180 s |
| climb-env | main | `test/protocol/climb-env-check.ts` | bun | 0.5 s | 180 s |
| drive | main | `test/protocol/drive-check.ts` | bun | 0.6 s | 180 s |
| physics-volume | main | `test/protocol/physics-volume-check.ts` | bun | 0.5 s | 180 s |
| motion-vectors | main | `tools/vectors/motion.ts --check` | bun | ? | 300 s |
| water-vectors | main | `tools/vectors/water.ts --check` | bun | 0.2 s | 180 s |
| water-import | main | `test/water/import-golden-check.ts` | bun | ? | 300 s |
| water-preview | main | `test/water/preview-check.ts` | bun | 3 s | 180 s |
| toast-group | main | `test/client/toast-group-test.ts` | bun | ? | 300 s |
| avatar | main | `test/client/avatar-test.ts` | bun | 1 s | 180 s |
| locomotion-clip | main | `test/client/locomotion-clip-test.mjs` | bun | 0.2 s | 180 s |
| fp-view | main | `test/client/fp-view-test.ts` | bun | 0.2 s | 180 s |
| reachwire | main | `test/shared/reachwire-test.ts` | bun | 0.2 s | 180 s |
| reach | main | `test/shared/reach-test.ts` | bun | 0.2 s | 180 s |
| ragdoll | main | `test/client/ragdoll-test.ts` | bun | 1.4 s | 180 s |
| agent-reach | main | `test/mcpl/reach-test.ts` | bun | 0.2 s | 180 s |
| landmarks | main | `test/client/landmarks-test.ts` | bun | 0.1 s | 180 s |
| reachlive | main | `test/client/reachlive-test.ts` | bun | 2 s | 180 s |
| text | main | `test/shared/text-test.ts` | bun | ? | 300 s |
| posture-tiles | main | `test/client/posture-tiles-test.ts` | bun | 0.5 s | 180 s |
| poseclip-parity | main | `test/mcpl/poseclip-parity-test.ts` | EIDOVERSE_DIR | 0.2 s | 180 s |
| held-pose-parity | main | `test/client/held-pose-parity-test.ts` | EIDOVERSE_DIR | 3 s | 180 s |
| pose-handler | main | `test/server/pose-handler-test.ts` | bun | 0.2 s | 180 s |
| plateanchor | main | `test/client/plateanchor-test.ts` | bun | 0.3 s | 180 s |
| platecard | main | `test/client/platecard-test.ts` | bun | 0.3 s | 180 s |
| flight | main | `test/client/flight-test.ts` | bun | 0.5 s | 180 s |
| firstperson-plate | main | `test/client/firstperson-plate-test.ts` | bun | 0.5 s | 180 s |
| typing-pill | main | `test/client/typing-pill-test.ts` | bun | 0.4 s | 180 s |
| bodyscale | main | `test/client/bodyscale-test.ts` | bun | 0.7 s | 180 s |
| worn-name | main | `test/client/worn-name-test.mjs` | bun | 0.1 s | 180 s |
| avatar-perf | main | `test/server/avatar-perf-test.ts` | bun | 0.5 s | 180 s |
| avatar-stamp | main | `test/client/avatar-stamp-test.ts` | bun | 0.3 s | 180 s |
| armsolve | main | `test/client/armsolve-test.ts` | bun | 0.2 s | 180 s |
| ammodoll | main | `test/client/ammodoll-test.ts` | bun | 8.4 s | 180 s |
| bodysim | main | `test/client/bodysim-test.ts` | bun | 0.5 s | 180 s |
| remotes-limp-edge | main | `test/client/remotes-limp-edge-test.ts` | bun | 0.5 s | 180 s |
| remotes-lifecycle | main | `test/client/remotes-lifecycle-test.ts` | bun | 1 s | 180 s |
| colliders | main | `test/client/collider-test.ts` | bun | 0.2 s | 180 s |
| supportclass | main | `test/client/supportclass-test.ts` | bun | 0.2 s | 180 s |
| support | main | `test/client/support-test.ts` | bun | 0.3 s | 180 s |
| structure-field | main | `test/shared/structure-field-test.ts` | bun | 0.2 s | 180 s |
| structure-edit | main | `test/shared/structure-edit-test.ts` | bun | 0.2 s | 180 s |
| structure-collider | main | `test/client/structure-collider-test.ts` | bun | 0.2 s | 180 s |
| collider-off-bodies | main | `test/client/collider-off-bodies-test.ts` | bun | 2 s | 180 s |
| agent-ground-anchor | main | `test/mcpl/agent-ground-anchor-test.ts` | bun | ? | 300 s |
| support-swap | main | `test/mcpl/support-swap-test.ts` | bun | ? | 300 s |
| knockdown | main | `test/server/knockdown-test.ts` | EIDOVERSE_DIR | ? | 300 s |
| sockets | main | `test/shared/sockets-test.ts` | bun | ? | 300 s |
| seats-store | main | `test/server/seats-store-test.ts` | bun | 0.9 s | 180 s |
| seatcore | main | `test/client/seatcore-test.ts` | bun | 0.3 s | 180 s |
| seatlab-measure | main | `test/client/seatlab-measure-test.ts` | bun | 1 s | 180 s |
| msgrate | main | `test/server/msgrate-test.ts` | bun | 2.8 s | 180 s |
| upload-cap | main | `test/server/upload-cap-test.ts` | bun | 0.6 s | 180 s |
| request-body-cap | main | `test/server/request-body-cap-test.ts` | bun | 1.2 s | 180 s |
| image-upload | main | `test/client/image-upload-test.ts` | bun | 2 s | 180 s |
| audio-upload | main | `test/client/audio-upload-test.ts` | bun | 2 s | 180 s |
| clientlog | main | `test/server/clientlog-test.ts` | bun | 3.5 s | 180 s |
| shape-render | main | `test/shared/shape-render-test.ts` | bun | ? | 300 s |
| originof | main | `test/client/originof-test.ts` | bun | ? | 300 s |
| renderer-cred | main | `test/server/renderer-cred-test.ts` | bun | ? | 300 s |
| renderer-join | main | `test/client/renderer-join-test.ts` | bun | 0.2 s | 180 s |
| render-health | main | `test/server/render-health-test.ts` | bun | 0.2 s | 180 s |
| replay | main | `test/protocol/replay-check.ts` | bun | 0.4 s | 180 s |
| replica-freeze | main | `test/shared/replica-freeze-test.ts` | bun | 0.5 s | 180 s |
| conformance | main | `test/protocol/compare.ts` | python3 + cryptography | 2.9 s | 180 s |
| sweep | main | `test/protocol/sweep.ts` | bun | 0.3 s | 180 s |
| oracle | main | `tools/import-v1/snapshot-oracle.ts` | bun | 0.4 s | 180 s |
| inplace | main | `test/protocol/inplace-check.ts` | bun | 15 s | 180 s |
| oneshot | main | `test/protocol/oneshot-check.ts` | bun | ? | 300 s |
| version-route | main | `test/client/version-route-test.ts` | bun | ? | 300 s |
| migrate-identities | main | `test/protocol/migrate-identities-check.ts` | python3 | 1.7 s | 180 s |
| oldworlds | main | `test/server/oldworlds-test.ts` | bun | 1.2 s | 180 s |
| descriptors | main | `test/shared/descriptor-defaults-test.ts` | bun | 0.1 s | 180 s |
| schema-layers | main | `test/shared/schema-layers-test.ts` | bun | 0.3 s | 180 s |
| light-readers | main | `test/client/light-readers-test.ts` | bun | 0.4 s | 180 s |
| ghost-mesh-size | main | `test/shared/ghost-mesh-size-test.ts` | bun | 12 s | 180 s |
| boot-init | main | `test/server/boot-init-test.ts` | bun | 0.5 s | 180 s |
| splash-lifecycle | main | `test/client/splash-lifecycle-test.mjs` | bun | 0.5 s | 180 s |
| bodygate | main | `test/client/bodygate-test.mjs` | bun | 0.5 s | 180 s |
| scheduler | main | `test/client/scheduler-test.ts` | bun | 0.3 s | 180 s |
| editor-range | main | `test/shared/editor-range-test.ts` | bun | 0.3 s | 180 s |
| editschema | main | `test/shared/editschema-test.ts` | bun | 0.5 s | 180 s |
| worldentity | main | `test/shared/worldentity-test.ts` | bun | 1.4 s | 180 s |
| edit-tabs | main | `test/client/edit-tabs-test.ts` | bun | 0.1 s | 180 s |
| layers | main | `test/shared/layers-test.ts` | bun | 0.2 s | 180 s |
| selection | main | `test/client/selection-test.ts` | bun | 0.2 s | 180 s |
| parts | main | `test/client/parts-test.ts` | bun | 0.2 s | 180 s |
| motioneval | main | `test/client/motioneval-test.ts` | bun | 0.2 s | 180 s |
| drag-q | main | `test/server/drag-q-test.ts` | bun | 0.2 s | 180 s |
| components-corpus | main | `test/shared/components-corpus-test.ts` | bun | 0.2 s | 180 s |
| component-needs | main | `test/shared/component-needs-test.ts` | bun | 0.6 s | 180 s |
| scriptcard-expect | main | `test/client/scriptcard-expect-test.ts` | bun | 0.5 s | 180 s |
| role-grammar | main | `test/shared/role-grammar-test.ts` | bun | 0.3 s | 180 s |
| rot | main | `test/shared/rot-test.ts` | bun | 0.1 s | 180 s |
| one-binding | main | `test/client/one-binding-test.ts` | bun | 0.3 s | 180 s |
| reexport-binding | main | `test/client/reexport-binding-test.mjs` | bun | 0.3 s | 180 s |
| wiring | main | `test/client/wiring-check.ts` | bun | 0.2 s | 180 s |
| onepose | main | `test/protocol/onepose-check.ts` | bun | 0.3 s | 180 s |
| helm-leave | main | `test/client/helm-leave-test.ts` | bun | 0.2 s | 180 s |
| dismount-height | main | `test/client/dismount-height-test.ts` | bun | 0.2 s | 180 s |
| latestread | main | `test/client/latestread-test.ts` | bun | ? | 300 s |
| chat-mention-insert | main | `test/client/chat-mention-insert-test.ts` | bun | ? | 300 s |
| chat-mention | main | `test/client/chat-mention-test.mjs` | bun | ? | 300 s |
| groundstep | main | `test/client/groundstep-test.mjs` | bun | ? | 300 s |
| csp | main | `test/client/csp-test.ts` | bun | ? | 300 s |
| build-gate | main | `test/client/build-gate-test.ts` | bun | 0.3 s | 180 s |
| capsule-recovery | main | `test/client/capsule-recovery-test.mjs` | bun | 10 s | 180 s |
| debug-tabs | main | `test/client/debug-tabs-test.ts` | bun | 0.3 s | 180 s |
| governor-xr | main | `test/client/governor-xr-test.ts` | bun | 0.2 s | 180 s |
| xr-entry-effects | main | `test/client/xr-entry-effects-test.mjs` | bun | 0.2 s | 180 s |
| xr-ring-repaint | main | `test/client/xr-ring-repaint-test.mjs` | bun | ? | 300 s |
| xr-session-lifecycle | main | `test/client/xr-session-lifecycle-test.mjs` | bun | 0.2 s | 180 s |
| xrpanels | main | `test/client/xrpanels-test.ts` | bun | 0.3 s | 180 s |
| xrpanels-contract | main | `test/client/xrpanels-contract-test.ts` | bun | 0.5 s | 180 s |
| xrpass | main | `test/client/xrpass-test.mjs` | bun | 0.3 s | 180 s |
| xrpixelratio | main | `test/client/xrpixelratio-test.mjs` | bun | 0.2 s | 180 s |
| xrpointer | main | `test/client/xrpointer-test.mjs` | bun | 0.2 s | 180 s |
| xrshadow | main | `test/client/xrshadow-test.mjs` | bun | 0.2 s | 180 s |
| framebudget | main | `test/shared/framebudget-test.mjs` | bun | 1 s | 180 s |
| gputime | main | `test/client/gputime-test.ts` | bun | 2.6 s | 180 s |
| draw-batches | main | `test/client/draw-batches-test.ts` | bun | 0.3 s | 180 s |
| shaderlang | main | `test/shared/shaderlang-test.ts` | bun | 0.3 s | 180 s |
| shader-emit | main | `test/client/shader-emit-test.ts` | bun | 0.6 s | 180 s |
| instances | main | `test/shared/instances-test.ts` | bun | 0.3 s | 180 s |
| gpulost | main | `test/client/gpulost-test.mjs` | bun | 0.3 s | 180 s |
| shaderbudget | main | `test/client/shaderbudget-test.mjs` | bun | ? | 300 s |
| shader-refused | main | `test/server/shader-refused-test.ts` | bun | ? | 300 s |
| render-aside | main | `test/client/render-aside-test.mjs` | bun | 0.3 s | 180 s |
| quadcolour | main | `test/client/quadcolour-test.mjs` | bun | 1.1 s | 180 s |
| headset-seen | main | `test/client/headset-seen-test.mjs` | bun | 0.2 s | 180 s |
| full-detail | main | `test/client/full-detail-test.ts` | bun | 0.2 s | 180 s |
| finger-curl | main | `test/client/finger-curl-test.mjs` | bun | 0.2 s | 180 s |
| backend-choice | main | `test/client/backend-choice-test.mjs` | bun | 0.2 s | 180 s |
| unknown-comp | main | `test/client/unknown-comp-test.ts` | bun | 1.1 s | 180 s |
| reach-order | main | `test/client/reach-order-test.ts` | bun | 1.5 s | 180 s |
| editcommit | main | `test/client/editcommit-test.ts` | bun | 0.8 s | 180 s |
| multi-move | main | `test/client/multi-move-test.ts` | bun | ? | 300 s |
| hierarchy-commit | main | `test/client/hierarchy-commit-test.ts` | bun | 0.6 s | 180 s |
| hierarchy | main | `test/shared/hierarchy-test.ts` | bun | 17 s | 180 s |
| verbclasses | main | `test/protocol/verbclasses-check.ts` | bun | 0 s | 180 s |
| authority-layers | main | `test/protocol/authority-layers-check.ts` | bun | 0 s | 180 s |
| object-root | main | `test/protocol/object-root-check.ts` | bun | 1.2 s | 180 s |
| ids | main | `test/protocol/ids-check.ts` | bun | 1.4 s | 180 s |
| r8 | main | `test/protocol/r8-check.ts` | bun | 0.9 s | 180 s |
| r9 | main | `test/protocol/r9-check.ts` | bun | 1.5 s | 180 s |
| r10 | main | `test/protocol/r10-check.ts` | bun | 1.7 s | 180 s |
| r11 | main | `test/protocol/r11-check.ts` | bun | 0.6 s | 180 s |
| names | main | `test/protocol/names-check.ts` | bun | 2.1 s | 180 s |
| parity | main | `test/protocol/parity-check.ts` | bun | 5.4 s | 180 s |
| directory | main | `test/protocol/directory-check.ts` | bun | 13 s | 180 s |
| keyhints | main | `test/client/keyhints-check.ts` | bun | 0 s | 180 s |
| upgrade | main | `test/protocol/upgrade-check.ts` | bun | 70 s | 350 s |
| hello-refused | main | `test/protocol/hello-refused-check.ts` | bun | ? | 300 s |
| server | main | `test/protocol/server-check.ts` | bun | 40 s | 200 s |
| worlds-route | main | `test/server/worlds-route-test.ts` | bun | 2.8 s | 180 s |
| served-routes | main | `test/server/served-routes-test.ts` | bun | 2.5 s | 180 s |
| native-login | main | `test/server/native-login-test.ts` | bun | 0.2 s | 180 s |
| mkconfig | main | `test/server/mkconfig-test.ts` | bun | 0.3 s | 180 s |
| heightmap-route | main | `test/server/heightmap-route-test.ts` | bun | 1.2 s | 180 s |
| config-env | main | `test/server/config-env-test.ts` | bun | 0.2 s | 180 s |
| fork-reset | main | `test/protocol/fork-reset-check.ts` | bun | 6 s | 180 s |
| fork-copy | main | `test/protocol/fork-copy-check.ts` | bun | 3.4 s | 180 s |
| simckpt | main | `test/protocol/simckpt-check.ts` | python3 + cryptography | ? | 300 s |
| statecache | main | `test/protocol/statecache-check.ts` | bun | ? | 300 s |
| foldparity | main | `test/protocol/foldparity-check.ts` | bun | ? | 300 s |
| blockers-mutants-a | main | `test/protocol/blockers-mutants.ts --group a` | bun | 110 s | 550 s |
| blockers-mutants-b | main | `test/protocol/blockers-mutants.ts --group b` | bun | 110 s | 550 s |
| blockers-mutants-c | main | `test/protocol/blockers-mutants.ts --group c` | bun | 110 s | 550 s |
| blockers-mutants-d | main | `test/protocol/blockers-mutants.ts --group d` | bun | 110 s | 550 s |
| blockers-mutants-e | main | `test/protocol/blockers-mutants.ts --group e` | bun | 110 s | 550 s |
| blockers-mutants-f | main | `test/protocol/blockers-mutants.ts --group f` | bun | 14 s | 180 s |
| scripts | main | `test/protocol/scripts-check.ts` | bun | 48 s | 240 s |
| scripting | main | `test/protocol/scripting-check.ts` | bun | 2 s | 180 s |
| grab | main | `test/protocol/grab-check.ts` | bun | 3.8 s | 180 s |
| shove | main | `test/protocol/shove-check.ts` | bun | 2 s | 180 s |
| shove-walker | main | `test/shared/shove-test.ts` | bun | 0.1 s | 180 s |
| own-names | main | `test/shared/own-names-test.ts` | bun | 0.1 s | 180 s |
| rand | main | `test/shared/rand-test.ts` | bun | 0.3 s | 180 s |
| force | main | `test/protocol/force-check.ts` | bun | ? | 300 s |
| physconst | main | `test/shared/physconst-test.ts` | bun | ? | 300 s |
| agentshove | main | `test/protocol/agentshove-check.ts` | bun | 165 s | 825 s |
| hands | main | `test/protocol/hands-check.ts` | bun | 1.2 s | 180 s |
| track-teleport | main | `test/client/track-teleport-test.ts` | bun | 0.2 s | 180 s |
| put-settle | main | `test/client/put-settle-test.ts` | bun | 0.2 s | 180 s |
| reset | main | `test/protocol/reset-check.ts` | bun | 1.7 s | 180 s |
| settle | main | `test/protocol/settle-check.ts` | bun | 5.4 s | 180 s |
| disabled | main | `test/protocol/disabled-check.ts` | bun | 1.2 s | 180 s |
| histdiff | main | `test/protocol/history-diff-check.ts` | bun | 0.3 s | 180 s |
| reachgate | main | `test/protocol/reachgate-check.ts` | bun | 22 s | 180 s |
| consent | main | `test/protocol/consent-check.ts` | bun | 0 s | 180 s |
| gates | main | `test/protocol/gates-check.ts` | bun | 0.1 s | 180 s |
| consent-client | main | `test/client/consent-client-test.ts` | bun | 0.2 s | 180 s |
| media-trust-tabs | main | `test/client/media-trust-tabs-test.ts` | bun | 0.1 s | 180 s |
| confirmcenter | main | `test/client/confirmcenter-test.ts` | bun | 0.5 s | 180 s |
| voiceconsent | main | `test/client/voiceconsent-test.mjs` | bun | 0.3 s | 180 s |
| rolespanels-access | main | `test/client/rolespanels-access-test.ts` | bun | ? | 300 s |
| people-menu | main | `test/client/people-menu-test.ts` | bun | ? | 300 s |
| groundpanel | main | `test/client/groundpanel-test.ts` | bun | ? | 300 s |
| editquad | main | `test/client/editquad-test.ts` | bun | ? | 300 s |
| windows-guard | main | `test/client/windows-guard-test.ts` | bun | 0.5 s | 180 s |
| history-rows | main | `test/protocol/history-rows-check.ts` | bun | 0.6 s | 180 s |
| scale | main | `test/protocol/scale-check.ts` | EIDOVERSE_DIR | 125 s | 625 s |
| roles | main | `test/protocol/roles-check.ts` | bun | 3.1 s | 180 s |
| batch2 | main | `test/protocol/batch2-check.ts` | bun | 1.9 s | 180 s |
| describe-particles | main | `test/protocol/describe-particles-check.ts` | bun | 1.1 s | 180 s |
| picture-note | main | `test/client/picture-note-test.ts` | bun | 0.3 s | 180 s |
| build | main | `test/protocol/build-check.ts` | bun | 1.5 s | 180 s |
| counter | main | `test/protocol/counter-check.ts` | bun | 2.2 s | 180 s |
| blueprint | main | `test/shared/blueprint-test.ts` | bun | 1.2 s | 180 s |
| shiplist | main | `test/protocol/shiplist-check.ts` | bun | 1.7 s | 180 s |
| agenttools | main | `test/protocol/agenttools-check.ts` | bun | 20 s | 180 s |
| look | main | `test/mcpl/look-test.ts` | bun | 0.2 s | 180 s |
| presence | main | `test/protocol/presence-check.ts` | bun | 10 s | 180 s |
| modhole | main | `test/protocol/modhole-check.ts` | bun | 0.1 s | 180 s |
| pretrans | main | `test/protocol/pretrans-check.ts` | python3 | 2.8 s | 180 s |
| soundclock | main | `test/protocol/soundclock-check.ts` | bun | 0.2 s | 180 s |
| sound | main | `test/shared/sound-test.ts` | bun | ? | 300 s |
| picture-look | main | `test/shared/picture-look-test.ts` | bun | ? | 300 s |
| replica-hierarchy | main | `test/shared/replica-hierarchy-test.ts` | bun | ? | 300 s |
| audioctx | main | `test/client/audioctx-test.ts` | bun | 0.2 s | 180 s |
| sound-listener | main | `test/client/sound-listener-test.ts` | bun | ? | 300 s |
| sound-editor | main | `test/client/sound-editor-test.ts` | bun | ? | 300 s |
| video | main | `test/protocol/video-check.ts` | bun | ? | 300 s |
| video-join | main | `test/protocol/video-join-check.ts` | bun | ? | 300 s |
| skypanel | main | `test/client/skypanel-state-test.ts` | bun | ? | 300 s |
| sky-bakelock | main | `test/client/sky-bakelock-test.mjs` | bun | 0.3 s | 180 s |
| sky-env-upright | main | `test/client/sky-env-upright-test.mjs` | bun | ? | 300 s |
| sky-swapchain | main | `test/client/sky-swapchain-test.mjs` | bun | 0.3 s | 180 s |
| sky-lifecycle | main | `test/client/sky-lifecycle-test.mjs` | bun | 0.2 s | 180 s |
| sky-engine-contract | main | `test/client/sky-engine-contract-test.mjs` | EIDOVERSE_DIR | 0.3 s | 180 s |
| sky-degrade | main | `test/client/sky-degrade-test.mjs` | bun | ? | 300 s |
| sky-domes | main | `test/client/sky-domes-test.mjs` | bun | 0.1 s | 180 s |
| sky-bands | main | `test/client/sky-bands-test.mjs` | bun | 0 s | 180 s |
| forecast | main | `test/client/forecast-test.ts` | bun | 0.2 s | 180 s |
| physics-off | main | `test/client/physics-off-test.ts` | bun | ? | 300 s |
| predict-pending | main | `test/client/predict-pending-test.ts` | bun | 0.5 s | 180 s |
| eidomodel | main | `test/protocol/eidomodel-check.ts` | bun | 0.7 s | 180 s |
| colour-picker-dom | main | `test/client/colour-picker-test.ts` | bun | ? | 300 s |
| alias | main | `test/mcpl/alias-test.ts` | bun | 0.4 s | 180 s |
| tool-replies | main | `test/mcpl/tool-replies-test.ts` | bun | ? | 300 s |
| agent-mesh-collision | main | `test/mcpl/agent-mesh-collision-test.ts` | bun | 92 s | 460 s |
| navgrid | main | `test/server/navgrid-test.ts` | bun | 64 s | 320 s |
| structure-threshold | main | `test/shared/structure-threshold-test.ts` | bun | 0.3 s | 180 s |
| structure-route | main | `test/shared/structure-route-test.ts` | bun | 0.3 s | 180 s |
| navgrid-rows | main | `test/client/navgrid-rows-test.ts` | bun | 6.3 s | 180 s |
| places | main | `test/mcpl/places-test.ts` | bun | 130 s | 650 s |
| blank-part-uvs | main | `test/server/blank-part-uvs-test.ts` | bun | 0.3 s | 180 s |
| storey-walk | main | `test/mcpl/storey-walk-test.ts` | bun | 1.5 s | 180 s |
| walk-support-lifecycle | main | `test/mcpl/walk-support-lifecycle-test.ts` | bun | 0.8 s | 180 s |
| agent-reads | main | `test/mcpl/agent-reads-test.ts` | bun | ? | 300 s |
| route-shape | main | `test/shared/route-shape-test.ts` | bun | 1.2 s | 180 s |
| door-unit | main | `test/mcpl/door-unit-test.ts` | bun | ? | 300 s |
| prelude-close | main | `test/mcpl/prelude-close-test.ts` | bun | ? | 300 s |
| manifest | main | `test/mcpl/manifest-test.ts` | bun | 0.2 s | 180 s |
| token-registry | main | `test/mcpl/token-registry-test.ts` | bun | 0.2 s | 180 s |
| door-media-whitelist | main | `test/mcpl/door-media-whitelist-test.mjs` | bun | 0.2 s | 180 s |
| door-bone-list | main | `test/mcpl/door-bone-list-test.ts` | bun | 0.3 s | 180 s |
| author-wire | main | `test/shared/author-wire-test.mjs` | bun | 0.2 s | 180 s |
| selfpose | main | `test/mcpl/selfpose-test.ts` | bun | 0.2 s | 180 s |
| effective-mcpl | main | `test/mcpl/effective-mcpl-test.ts` | bun | ? | 300 s |
| headless-core | main | `test/mcpl/headless-core-test.ts` | bun | ? | 300 s |
| effective | main | `test/mcpl/effective-test.ts` | bun | ? | 300 s |
| stretched-support | main | `test/mcpl/stretched-support-test.ts` | bun | ? | 300 s |
| uneven-support | main | `test/client/uneven-support-test.ts` | bun | ? | 300 s |
| stretched-places | main | `test/mcpl/stretched-places-test.ts` | bun | ? | 300 s |
| door-body | main | `test/mcpl/door-body-test.ts` | bun | ? | 300 s |
| body-state | main | `test/mcpl/body-state-test.ts` | bun | 8 s | 180 s |
| body-state-rigs | main | `test/mcpl/body-state-rigs-test.ts` | EIDOVERSE_DIR | 1 s | 180 s |
| modclose-support | main | `test/mcpl/modclose-support-test.ts` | EIDOVERSE_DIR | 3 s | 180 s |
| body-runtime | main | `test/client/body-runtime-test.ts` | EIDOVERSE_DIR | 0.5 s | 180 s |
| glb2vrm | main | `test/shared/glb2vrm-test.ts` | bun | 1 s | 180 s |
| import-tripo-avatar | main | `test/shared/import-tripo-avatar-test.ts` | bun | ? | 300 s |
| vrmheight | main | `test/server/vrmheight-test.ts` | bun | 0.6 s | 180 s |
| shape-attach | main | `test/shared/shape-attach-test.ts` | bun | 0.7 s | 180 s |
| shape-physics | main | `test/shared/shape-physics-test.ts` | bun | 0.7 s | 180 s |
| shape-import | main | `test/shared/shape-import-test.ts` | bun | 0.4 s | 180 s |
| buildcheck | main | `test/server/buildcheck-test.ts` | bun | 18 s | 180 s |
| buildcheck-queue | main | `test/server/buildcheck-queue-test.ts` | bun | 7.4 s | 180 s |
| buildcheck-route | main | `test/mcpl/buildcheck-route-test.ts` | bun | 22 s | 180 s |
| flight-exit | main | `test/mcpl/flight-exit-test.ts` | bun | 3 s | 180 s |
| door-is-error | main | `test/mcpl/door-is-error-test.ts` | bun | 280 s | 1400 s |
| door-wording | main | `test/shared/door-wording-test.ts` | bun | ? | 300 s |
| stdio-door | main | `test/mcpl/stdio-door-test.ts` | bun | 14 s | 180 s |
| consent-replay | main | `test/mcpl/consent-replay-test.ts` | bun | ? | 300 s |
| history-request | main | `test/client/history-request-test.ts` | bun | 0.3 s | 180 s |
| command-replies | main | `test/client/command-replies-test.ts` | bun | ? | 300 s |
| scenegraph-scripts | main | `test/client/scenegraph-scripts-test.ts` | bun | ? | 300 s |
| library-fetch | main | `test/mcpl/library-fetch-test.ts` | bun | ? | 300 s |
| named-pose | main | `test/client/named-pose-test.ts` | bun | 2.6 s | 180 s |
| presence-session | main | `test/server/presence-session-test.ts` | bun | 1.5 s | 180 s |
| other-body-pose | main | `test/mcpl/other-body-pose-test.ts` | bun | 6 s | 180 s |
| settled-pose | main | `test/server/settled-pose-test.ts` | bun | 0.5 s | 180 s |
| pose-provenance | main | `test/mcpl/pose-provenance-test.ts` | bun | 0.5 s | 180 s |
| skystamp | main | `test/shared/skystamp-test.ts` | bun | 0.5 s | 180 s |
| skywatch | main | `test/shared/skywatch-test.ts` | bun | 1.3 s | 180 s |
| grant-command | main | `test/client/grant-command-test.ts` | bun | 0.3 s | 180 s |
| environment-realizer | main | `test/client/environment-realizer-test.ts` | bun | 0.3 s | 180 s |
| grass-quality | main | `test/client/grass-quality-test.ts` | bun | 0.3 s | 180 s |
| terrainshape | main | `test/shared/terrainshape-test.ts` | bun | 0.2 s | 180 s |
| flora | main | `test/client/flora-test.ts` | bun | 0.2 s | 180 s |
| grant-until | main | `test/client/grant-until-test.ts` | bun | 1 s | 180 s |
| lite-graph | main | `test/client/lite-graph-test.ts` | bun | 1 s | 180 s |
| lite-choice | main | `test/client/lite-choice-test.mjs` | bun | 0.2 s | 180 s |
| net-send-shape | main | `test/client/net-send-shape-test.ts` | bun | 1 s | 180 s |
| first-name-account | main | `test/client/first-name-account-test.ts` | bun | 1 s | 180 s |
| retired-commands | main | `test/client/retired-commands-test.ts` | bun | 1 s | 180 s |
| animnames-retry | main | `test/client/animnames-retry-test.ts` | bun | 2.5 s | 180 s |
| screenshots | main | `test/harness/bun-test.ts test/server/screenshots-test.ts` | bun | 9 s | 180 s |
| snapframe-render | main | `test/client/snapframe-render-test.ts` | bun | 0.1 s | 180 s |
| snapframe | main | `test/server/snapframe-test.ts` | bun | 2 s | 180 s |
| anim-backpressure | main | `test/server/anim-backpressure-test.ts` | bun | 0.3 s | 180 s |
| anim-wire | main | `test/mcpl/anim-wire-test.ts` | bun | 6 s | 180 s |
| panels | main | `test/client/panels-test.ts` | bun | 1 s | 180 s |
| panels-history | main | `test/client/panels-history-test.ts` | bun | ? | 300 s |
| panels-schema | main | `test/client/panels-schema-test.ts` | bun | 0.3 s | 180 s |
| dock | main | `test/client/dock-test.ts` | bun | 2.5 s | 180 s |
| perfscope | main | `test/client/perfscope-test.ts` | bun | 0.5 s | 180 s |
| clickuse | main | `test/client/clickuse-test.ts` | bun | 0.3 s | 180 s |
| bodies-wear | main | `test/client/bodies-wear-test.mjs` | bun | 1 s | 180 s |
| settings-panels | main | `test/client/settings-panels-test.ts` | bun | 0.5 s | 180 s |
| dropdown | main | `test/client/dropdown-test.ts` | bun | 0.3 s | 180 s |
| namereveal | main | `test/client/namereveal-test.mjs` | bun | 0.2 s | 180 s |
| mention-regex | main | `test/mcpl/mention-regex-test.mjs` | bun | 0.2 s | 180 s |
| icons | main | `test/client/icons-test.ts` | bun | 0.2 s | 180 s |
| dwell | main | `test/client/dwell-test.mjs` | bun | 0.2 s | 180 s |
| bus-events | main | `test/client/bus-events-test.ts` | bun | 0.2 s | 180 s |
| actions | main | `test/client/actions-test.mjs` | bun | 0.2 s | 180 s |
| edittheme | main | `test/client/edittheme-test.ts` | bun | 0.3 s | 180 s |
| components-inspector | main | `test/shared/components-inspector-test.ts` | bun | 0.8 s | 180 s |
| chat-resync-wire | main | `test/client/chat-resync-wire-test.ts` | bun | 0.2 s | 180 s |
| chat-log | main | `test/client/chat-log-test.ts` | bun | 0.2 s | 180 s |
| chat-scrollback | main | `test/client/chat-scrollback-test.ts` | bun | 10.5 s | 180 s |
| attention | main | `test/client/attention-test.ts` | bun | 0.7 s | 180 s |
| surface-hold | main | `test/client/surface-hold-test.ts` | bun | 19 s | 180 s |
| sfu-adapter | main | `test/server/sfu-adapter-test.ts` | bun | 0.5 s | 180 s |
| relay-decision | main | `test/server/relay-decision-test.ts` | bun | 0.2 s | 180 s |
| sfu-mic-intent-race | main | `test/client/sfu-mic-intent-race-test.mjs` | bun | 0.3 s | 180 s |
| voicesfu-devtrack | main | `test/client/voicesfu-devtrack-test.mjs` | bun | 0.3 s | 180 s |
| voicesfu-recovery | main | `test/client/voicesfu-recovery-test.mjs` | bun | 0.3 s | 180 s |
| sfu-mic-gated | main | `test/client/sfu-mic-gated-test.mjs` | bun | 0.3 s | 180 s |
| mic-ptt | main | `test/client/mic-ptt-test.mjs` | bun | 7.2 s | 180 s |
| micgate-onset | main | `test/client/micgate-onset-test.mjs` | bun | 0.1 s | 180 s |
| mic-gate-envelope | main | `test/client/mic-gate-envelope-test.mjs` | bun | ? | 300 s |
| mictoggle-glyph | main | `test/client/mictoggle-glyph-test.mjs` | bun | 6.4 s | 180 s |
| mic-meter-gate | main | `test/client/mic-meter-gate-test.mjs` | bun | 1.6 s | 180 s |
| mic-room-hears | main | `test/client/mic-room-hears-test.mjs` | bun | ? | 300 s |
| voicemouths-cue | main | `test/client/voicemouths-cue-test.mjs` | bun | 16 s | 180 s |
| stt-ptt | main | `test/client/stt-ptt-test.mjs` | bun | ? | 300 s |
| stt-mute | main | `test/client/stt-mute-test.mjs` | bun | 3.1 s | 180 s |
| micstate | main | `test/client/micstate-test.mjs` | bun | 0.6 s | 180 s |
| voice-wire | main | `test/shared/voice-wire-test.ts` | bun | 2 s | 180 s |
| voice-wire-mutation | main | `test/server/voice-wire-mutation-test.ts` | bun | 10.5 s | 180 s |
| voicesource-real | main | `test/client/voicesource-real-test.mjs` | bun | 0.2 s | 180 s |
| captions | main | `test/shared/captions-test.ts` | bun | 0.2 s | 180 s |
| voicebot | main | `test/services/voicebot-test.ts` | bun | 3 s | 180 s |
| captionbot | main | `test/services/captionbot-test.ts` | bun | 6 s | 180 s |
| captionbot-cli | main | `test/services/captionbot-cli-test.ts` | bun | 25 s | 180 s |
| tts-fault | main | `test/client/tts-fault-test.ts` | bun | 0.5 s | 180 s |
| spoken-form | main | `test/client/spoken-form-test.mjs` | bun | 0.2 s | 180 s |
| ttsrow | main | `test/client/ttsrow-test.mjs` | bun | 0.5 s | 180 s |
| particles | main | `test/client/particles-test.ts` | bun | 1 s | 180 s |
| particles-host | main | `test/client/particles-host-test.ts` | bun | 0.2 s | 180 s |
| shadow-fade | main | `test/client/shadow-fade-test.mjs` | bun | 1 s | 180 s |
| shadow-fade-mutants | main | `test/client/shadow-fade-test.mjs --mutants` | bun | ? | 300 s |
| warm-release | main | `test/client/warm-release-test.mjs` | bun | ? | 300 s |
| lamp-slot-policy | main | `test/client/lamp-slot-policy-test.mjs` | bun | 0.5 s | 180 s |
| lamp-skin | main | `test/client/lamp-skin-test.mjs` | bun | 0.3 s | 180 s |
| transmission | main | `test/client/transmission-test.mjs` | bun | 0.5 s | 180 s |
| avatar-lamp | main | `test/client/avatar-lamp-test.mjs` | bun | 0.3 s | 180 s |
| body-shadow-gate | main | `test/client/body-shadow-gate-test.mjs` | bun | 0.3 s | 180 s |
| frames-layout | main | `test/client/frames-layout-test.ts` | bun | 1 s | 180 s |
| lantern | main | `test/client/lantern-test.ts` | bun | 1 s | 180 s |
| frames-resize | main | `test/client/frames-resize-test.ts` | bun | 0.2 s | 180 s |
| models-field | main | `test/client/models-field-test.ts` | bun | 1 s | 180 s |
| lod-policy | main | `test/client/lod-policy-test.ts` | bun | 0.3 s | 180 s |
| lod-client | main | `test/client/lod-client-test.ts` | bun | 20 s | 180 s |
| texture-filter | main | `test/client/texture-filter-test.ts` | bun | ? | 300 s |
| realized-lifecycle | main | `test/client/realized-lifecycle-test.ts` | bun | 0.7 s | 180 s |
| components-wire | main | `test/client/components-wire-test.ts` | bun | 1.2 s | 180 s |
| axes | main | `test/shared/axes-test.ts` | bun | ? | 300 s |
| catalogue | main | `test/protocol/catalogue-check.ts` | bun | ? | 300 s |
| compose | main | `test/shared/compose-test.ts` | bun | ? | 300 s |
| translate | main | `test/protocol/translate-check.ts` | bun | 6 s | 180 s |
| owners | main | `test/protocol/owners-check.ts` | bun | ? | 300 s |
| setup | main | `test/protocol/setup-check.ts` | bun | 3 s | 180 s |
| importer | main | `test/protocol/importer-check.ts` | bun | 1.2 s | 180 s |
| eidosim-v1 | main | `test/protocol/import-v1/eidosim-v1-test.ts` | bun | 0.2 s | 180 s |
| channelbox | main | `test/shared/channelbox-test.ts` | bun | ? | 300 s |
| euler | main | `test/client/euler-test.ts` | bun | 0.3 s | 180 s |
| last-world | main | `test/client/last-world-test.ts` | bun | 0.6 s | 180 s |
| event-wire | main | `test/mcpl/event-wire-test.ts` | bun | 0.1 s | 180 s |
| join-rfc005 | main | `test/mcpl/join-rfc005-test.ts` | bun | 20 s | 180 s |
| denoise | main | `test/mcpl/denoise-test.ts` | bun | 6 s | 180 s |
| unstuck | main | `test/client/unstuck-test.ts` | bun | ? | 300 s |
| unstuck-tools | main | `test/mcpl/unstuck-tools-test.ts` | bun | ? | 300 s |
| killz-slumped | main | `test/server/killz-slumped-test.ts` | bun | 32 s | 180 s |
| getup-floor | main | `test/client/getup-floor-test.ts` | bun | 3 s | 180 s |
| arrival-hold | main | `test/client/arrival-hold-test.ts` | bun | 0.5 s | 180 s |
| arrivalhold | main | `test/client/arrivalhold-test.ts` | bun | 0.5 s | 180 s |
| geom-followup | main | `test/server/geom-followup-test.ts` | bun | 1 s | 180 s |
| consent-scripts-list | main | `test/server/consent-scripts-list-test.ts` | bun | 2 s | 180 s |
| custody-save | main | `test/server/custody-save-test.ts` | bun | 0.1 s | 180 s |
| briefing | main | `test/server/briefing-test.ts` | bun | ? | 300 s |
| door-frame | main | `test/mcpl/door-frame-test.ts` | bun | ? | 300 s |
| auth | main | `test/server/auth-test.ts` | bun | 4 s | 180 s |
| door-reresolve | main | `test/server/door-reresolve-test.ts` | bun | ? | 300 s |
| upload-rate | main | `test/server/upload-rate-test.ts` | bun | ? | 300 s |
| door-admit-revoke | main | `test/mcpl/door-admit-revoke-test.ts` | bun | ? | 300 s |
| mutant-anchors | main | `test/gate/mutant-anchors-check.ts` | bun | ? | 300 s |
| wp5-verdict | main | `test/water/wp5-verdict-test.ts` | bun | ? | 300 s |
| render-real-verdict | main | `test/client/render-real-verdict-test.ts` | bun | 0.2 s | 180 s |
| actionbar | main | `test/client/actionbar-test.ts` | bun | ? | 300 s |
| aux-binding | main | `test/server/aux-binding-test.ts` | bun | ? | 300 s |
| keepalive | main | `test/server/keepalive-test.ts` | bun | 15 s | 180 s |
| chatbridge | main | `test/services/chatbridge-test.ts` | bun | 15 s | 180 s |
| spoken-say-door | main | `test/server/spoken-say-door-test.ts` | bun | ? | 300 s |
| sfu | main | `test/server/sfu-test.ts` | bun | 22 s | 180 s |
| sfu-verb-gate | main | `test/server/sfu-verb-gate-test.mjs` | bun | 14 s | 180 s |
| tts | main | `test/client/tts-test.ts` | bun | ? | 300 s |
| heightmap-readiness | main | `test/mcpl/heightmap-readiness-test.ts` | bun | 6 s | 180 s |
| emitter-percept | main | `test/mcpl/emitter-percept-test.ts` | bun | ? | 300 s |
| typing-relay | main | `test/mcpl/typing-relay-test.ts` | bun | 42 s | 210 s |
| door-cap-gate-live | main | `test/mcpl/door-cap-gate-live-test.mjs` | bun | 13 s | 180 s |
| mention-delivery | main | `test/server/mention-delivery-test.ts` | bun | ? | 300 s |
| one-libvips | main | `test/server/one-libvips-test.ts` | bun | 22 s | 180 s |
| ragdoll-floor | main | `test/client/ragdoll-floor-test.ts` | bun | 33 s | 180 s |
| snap-settle | main | `test/client/snap-settle-test.ts` | bun | 5 s | 180 s |
| lod-normals | main | `test/server/lod-normals-test.ts` | bun | ? | 300 s |
| help-words | main | `test/shared/help-words-test.ts` | bun | ? | 300 s |
| detach | main | `test/server/detach-test.ts` | bun | ? | 300 s |
| gzcache | main | `test/server/gzcache-test.ts` | bun | ? | 300 s |
| join-rate | main | `test/server/join-rate-test.ts` | bun | ? | 300 s |
| perflog | main | `test/server/perflog-test.ts` | bun | ? | 300 s |
| geom-gate | main | `test/server/geom-gate-test.ts` | bun | ? | 300 s |
| zero-off | main | `test/server/zero-off-test.ts` | bun | ? | 300 s |
| geom-retry | main | `test/mcpl/geom-retry-test.ts` | bun | ? | 300 s |
| gz-stall | main | `test/server/gz-stall-test.ts` | bun | ? | 300 s |
| gpu-noise | main | `test/harness/gpu-noise-test.ts` | bun | ? | 300 s |
| xr-headset-entry | main | `test/client/xr-headset-entry-test.mjs` | bun | ? | 300 s |
| ktx2-resize | main | `test/server/ktx2-resize-test.ts` | bun | 0.5 s | 180 s |
| vrm-ktx2-mark | main | `test/server/vrm-ktx2-mark-test.ts` | bun | 0.1 s | 180 s |
| lod-budget | main | `test/server/lod-budget-test.ts` | bun | 1.7 s | 180 s |
| store-variants | main | `test/server/store-variants-test.ts` | bun | 33 s | 180 s |
| object-lod | main | `test/server/object-lod-test.ts` | bun | 55 s | 275 s |
| seat-lifecycle | main | `test/server/seat-lifecycle-test.ts` | EIDOVERSE_DIR | 16 s | 180 s |
| name-snowball | main | `test/client/name-snowball-test.ts` | bun | 0.3 s | 180 s |
| presence-clock | main | `test/client/presence-clock-test.ts` | bun | 0.3 s | 180 s |
| eidoindex-store | main | `test/server/eidoindex-store-test.ts` | bun | 0.3 s | 180 s |
| render-census | main | `test/client/render-census-test.mjs` | bun | 0.3 s | 180 s |
| typing-mcpl | main | `test/server/typing-mcpl-test.ts` | bun | ? | 300 s |
| level-dive | browser | `test/water/level-dive-check.ts` | Chromium | ? | 300 s |
| water-cross | browser | `test/water/crossing-pipelines-check.ts` | Chromium | 90 s | 450 s |
| render-real | browser | `test/client/render-real-check.ts` | Chromium | 60 s | 300 s |
| browser | browser | `test/protocol/browser-check.ts` | Chromium | 1.5 s | 180 s |
| client | browser | `test/protocol/client-check.ts` | Chromium | 60 s | 300 s |
| refusedjoin | browser | `test/protocol/refusedjoin-check.ts` | Chromium | 150 s | 750 s |
| harness | browser | `test/client/harness-test.ts` | Chromium | ? | 300 s |
| client-b2 | browser | `test/protocol/batch2-probe.ts` | Chromium | 19 s | 180 s |
| access-panel | browser | `test/protocol/access-panel-probe.ts` | Chromium | ? | 300 s |
| lock-strength | browser | `test/client/lock-strength-test.ts` | Chromium | 10 s | 180 s |
| swim-lists | browser | `test/client/swim-lists-test.ts` | Chromium | 10 s | 180 s |
| build-client | browser | `test/protocol/build-probe.ts` | Chromium | 8.1 s | 180 s |
| multi-move-browser-a | browser | `test/protocol/multi-move-probe.ts --group a` | Chromium | 95 s | 475 s |
| multi-move-browser-b | browser | `test/protocol/multi-move-probe.ts --group b` | Chromium | 80 s | 400 s |
| comps-parity | browser | `test/client/comps-parity-test.ts` | Chromium | ? | 300 s |
| world-card | browser | `test/client/world-card-probe.ts` | Chromium | ? | 300 s |
| shiplist-probe | browser | `test/protocol/shiplist-probe.ts` | Chromium | 197 s | 985 s |
| xss-probe | browser | `test/protocol/xss-probe.ts` | Chromium | 15 s | 180 s |
| sky-banded-bake | browser | `test/client/sky-banded-bake-test.mjs` | Chromium | 3 s | 180 s |
| party-probe | browser | `test/protocol/party-probe.ts` | Chromium | 48 s | 240 s |
| colour-picker | browser | `test/client/colour-picker-bench.ts` | Chromium | 8.1 s | 180 s |
| vrmic-exec | browser | `test/client/vrmic-exec-test.mjs` | Chromium | 0.5 s | 180 s |
| xr-nullfb | browser | `test/client/xr-nullfb-test.mjs` | Chromium | 0.3 s | 180 s |
| xr-lifecycle | browser | `test/client/xr-lifecycle-probe.mjs` | Chromium | 28 s | 180 s |
| xr-quad-softswap | browser | `test/client/xr-quad-softswap-probe.mjs` | Chromium | 22 s | 180 s |
| xr-eye-binding | browser | `test/client/xr-eye-binding-probe.mjs` | Chromium | 2 s | 180 s |
| htmlmesh-pick | browser | `test/client/htmlmesh-pick-probe.mjs` | Chromium | 3 s | 180 s |
| xr-confirm | browser | `test/client/xr-confirm-probe.mjs` | Chromium | 25 s | 180 s |
| xr-session | browser | `test/client/xr-session-probe.mjs` | Chromium | 26 s | 180 s |
| xr-mirror | browser | `test/client/xr-mirror-probe.mjs` | Chromium | 60 s | 300 s |
| vrmic | browser | `test/client/vrmic-probe.mjs` | Chromium | 60 s | 300 s |
| xr-pointer | browser | `test/client/xr-pointer-probe.mjs` | Chromium | 60 s | 300 s |
| xr-quad-colour | browser | `test/client/xr-quad-colour-probe.mjs` | Chromium | 60 s | 300 s |
| htmlmesh-wrap | browser | `test/client/htmlmesh-wrap-probe.mjs` | Chromium | 2 s | 180 s |
| emenu-probe | browser | `test/client/emenu-probe.mjs` | Chromium | 59 s | 295 s |
| capnotice-probe | browser | `test/client/capnotice-probe.mjs` | Chromium | 59 s | 295 s |
| boot-check | browser | `test/client/boot-check.mjs` | Chromium | 30 s | 180 s |
| syncgate-probe | browser | `test/client/syncgate-probe.mjs` | Chromium | 19 s | 180 s |
| logo-probe | browser | `test/client/logo-probe.mjs` | Chromium | 31 s | 180 s |
| lite-banner-probe | browser | `test/client/lite-banner-probe.mjs` | Chromium | 44 s | 220 s |
| snap-at-probe | browser | `test/client/snap-at-probe.mjs` | Chromium | 42 s | 210 s |
| library-badge-probe | browser | `test/client/library-badge-probe.mjs` | Chromium | 56 s | 280 s |
| panels-tour-probe | browser | `test/client/panels-tour-probe.mjs` | Chromium | 46 s | 230 s |
| point-shadow-leak | browser | `test/client/point-shadow-leak-test.mjs` | Chromium | ? | 300 s |
| clone-discard | browser | `test/client/clone-discard-check.ts` | Chromium | ? | 300 s |
| unstuck-probe | browser | `test/client/unstuck-probe.mjs` | Chromium | ? | 300 s |
| client-tools | browser | `test/harness/run-client.ts --import-only --skip-suites --strict-env` | Chromium | 202 s | 1010 s |
| xr-headset-entry-probe | browser | `test/client/xr-headset-entry-probe.mjs` | Chromium | 20 s | 180 s |
| heightmap-readiness-browser | browser | `test/client/heightmap-readiness-browser-test.ts` | Chromium | ? | 300 s |
| getup-browser | browser | `test/client/getup-browser-probe.ts` | Chromium | ? | 300 s |
| foliage | browser | `test/client/foliage-probe.mjs` | Chromium | ? | 300 s |
<!-- END GENERATED -->
