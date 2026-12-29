# The test gate

`test/gate/run.ts` is the test gate (its output and its CI workflow say `protocol gate`). It runs every protocol suite in its own process, in three lanes, and it
passes only when every suite passed and none was skipped. This file describes what the gate needs and how it reports.
Suites are discovered automatically under `test/` by filename (`test/gate/suites.ts`), and `bun test/gate/run.ts --manifest` prints the live suite table.

## Running it

```sh
bun install --frozen-lockfile                 # in the checkout root and in client/ (mcpl/ needs .siblings/: --siblings installs it)
bun test/gate/run.ts --siblings          # clones/pins agent-framework, mcpl-core-ts and voice-kit in .siblings/ (gitignored; never a working copy beside the checkout), builds them, and installs mcpl/ and services/caption-bot/, whose file: deps point there (the preflight refuses a copy that isn't the pin's build)
CHROME=/path/to/chrome EIDOVERSE_DIR=/path/to/eidoverse-video bun test/gate/run.ts    # or: bun run test:protocol
```

`.siblings/` is named by `mcpl/package.json` and `mcpl/bun.lock`, `services/caption-bot/package.json` and its
`bun.lock`, `test/gate/run.ts` and `deploy/deploy-vps.sh`; moving it means changing all of them and re-locking in one step.

Exit 0 from the full run means the gate passed; from a run of named suites, a `--lane` or one `--shard` it means only that part passed
(the last line says PARTIAL PASS or SHARD). Exit 1 means a suite failed, a suite or a check was skipped, or the preflight found a
problem (it lists each one). Exit 2 means a bad argument.

Other forms, none of which is the gate:

| command | what it does |
|---|---|
| `bun test/gate/run.ts hostile phys` | runs only the named suites; the end says `PARTIAL PASS … this is not the gate` |
| `bun test/gate/run.ts --lane core` | runs one lane (`core`, `main` or `browser`), also reported as partial |
| `bun test/gate/run.ts --manifest` | prints the live table of all discovered suites, their lanes, needs and timeouts |

## Runtimes

Runtime versions are declared in one place, `package.json` `"engines"`. Before any suite runs, the gate prints the
version it found of each runtime next to the declared one.

| runtime | declared | rule | where the gate finds it |
|---|---|---|---|
| bun | 1.4.5 | that or a newer 1.x (a newer one is printed as a note); an older one is refused | the bun running the gate (`process.execPath`). Every nested `bun` a suite spawns is that same binary: its directory goes first on the children's PATH |
| python3 | 3.12, with `cryptography` | same major; the `cryptography` module must import | `PYTHON`, else `python3` on PATH. Suites declaring `// gate: needs="python3 + cryptography"` or `needs=python3` require it |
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
- a suite launches a Chromium but isn't in the browser lane (`// gate: lane=browser`). The gate reads each suite and the local modules it imports
  for `scratchBench(`, `browserBench(`, playwright, puppeteer, `chromium.launch`, `--remote-debugging-port`, or the
  marker comment `gate: launches a browser`;
- two discovered suites derive the same name, or a `// gate:` header carries an unknown key or invalid value.

## Lanes

Every lane is required. They run in this order:

1. **core** covers the pins, transactions and security: the spec and hygiene checks (`kernel`, `trig`, `laws`,
   `engine`, `normative`, `gov-reserved`, `diffcheck`, `hygiene`, `procgroup`), `nov1`, `vocab`, `authority` (which holds the
   storage and durability rows), `access`, `identity`, `scars`, `reset-race`, `txn` (every request ends committed,
   rolled-back or ambiguous; one request capability rechecked at both await-to-commit seams) and `txn-mutants` (each
   `txn` row turns red under its mutation). It runs first, and the first failure or skip stops the gate.
   Every later suite is then reported as skipped, with "the core lane failed at …" as the reason.
2. **main** is every other suite that needs no browser (the default when no `lane=` tag is set).
3. **browser** is every suite that drives a headless Chromium (`// gate: lane=browser`). They run one at a time. Inside `client-tools`, the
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
| `EIDOVERSE_DIR` | `<suite dir>/library` (empty) by default; **the browser lane and `needs=EIDOVERSE_DIR` suites require it** | the asset library is a separate public repo, `SkyeShark/eidoverse-video`, pinned at `9acc1528b2febac11338107645ef500a95985ca5`. Set `EIDOVERSE_DIR` to a checkout of it; without one the gate fails before any suite runs, naming the clone command. Browser suites and suites with `// gate: needs=EIDOVERSE_DIR` see it read-only; every other suite keeps its empty library |
| `OPT_DIR`, `WORLDS_DIR`, `PATCH_DIR` | `<suite dir>/{opt,worlds,patched}`; `opt` is seeded with the files git tracks under `test/fixtures/props/` (today `ball.glb`, served as `props/ball.glb`) | nothing writes into the checkout's `assets/opt`, `worlds/` or `patched/`; no host cache is visible, but the repo's own committed fixtures are |
| `PATH` | the gate's bun directory, then the host's PATH | a nested `bun` is the declared bun |
| `BUN_RUNTIME_TRANSPILER_CACHE_PATH` | `0` | a cached transpile once hid a stale module |
| `SKIP_OPT_SWEEP` | `1` | no boot-time re-encoding of the store |
| `PYTHON`, `CHROME` | the binaries the preflight checked | the suites use what the gate verified |

Each suite gets a lane default timeout (**180 s** for `core` and `main`, **300 s** for `browser`), unless the file sets
`// gate: timeout=<seconds>`. When a suite times out, the gate sends SIGTERM to the whole group, waits 5 s, then sends
SIGKILL. When a suite exits, the gate SIGKILLs whatever is left in its group: a server, a sandbox process or a Chromium
the suite left running. The count shows on the suite's line as `killed N leftover process(es)` and again in the tally.
The suite's directory is then removed.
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
| a line `FLAKY <row>: <cause>, <n> attempts` | an in-row retry after a named inconclusive attempt. Counted and listed in the tally and receipt; fails the gate under `--strict-flaky` (`GATE_STRICT_FLAKY=1`) |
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
  flaky, retried: 0 (none)
protocol gate: PASS
```

On a host with its own guards (a flock that keeps headless Chromes one at a time, a memory guard), set
`PROTOCOL_HEADLESS_LOCK=<lock file>` and `PROTOCOL_PERF_GUARD=<script>`. Each browser suite then runs as
`flock <lock> bash <script> -t <timeout> -- bun <suite>`. Neither is needed anywhere else.

## Operating systems and receipts

The gate is meant to run the same on **Linux, macOS and Windows**. A suite's leftover processes are found and killed per
OS (`server/proc-group.ts`: `/proc` on Linux, `ps` on macOS, the suite's job object on Windows), and PATH is searched
with the OS's own separator. The script sandbox tells a starved process from a stuck script with `/proc` CPU time on
Linux and, where there is no `/proc`, by whether the process ever took the job (scripts-check I8 and I8n).

`.github/workflows/protocol-gate.yml` runs the whole gate on all three OSes on every PR and on pushes to `main` and
the protocol PR's own branch, and each run uploads a receipt (`--receipt <file>`): the head (on a pull_request run, GitHub's merge of the PR
into its base), whether the tree was dirty, OS, runtimes, the asset library's head, every suite's result and a hash of its
output, `optional` and `flaky` tallies, `runAttempt` (from `GITHUB_RUN_ATTEMPT` on CI, so a manual rerun leaves a trace in the receipt and on the PR checks page; `overwrite: true` replaces the prior attempt's shard receipt artifact, so the attempt-1 job log in GitHub Actions holds what failed), and one hash over all of them; on a pull_request run, also the PR's own head (`prHead`) and the merge's parents
(`mergeOf`), in each shard's receipt and in the merged `gate-receipt-<os>.json`. That receipt, not a sentence in a PR
comment, is the evidence of a pass.

The macOS and Windows paths were first written on Linux (the macOS process path against `ps`, the Windows tree walk on
fixed tables, the no-`/proc` sandbox path by switching the reading off). They now run for real in that workflow, so its
macOS and Windows jobs, not a Linux run, are the evidence for them.

## Suites and in-file `// gate:` tags

Suites are discovered by walking `test/` (skipping `labs/`, `stubs/`, `fixtures/`, `node_modules/`, and dot folders) for
files matching `/-(test|check|probe)\.(ts|mjs|js)$/`. The filename is the suite name (`-(test|check).<ext>` stripped;
`-probe` kept for `*-probe.<ext>`). Two files that derive the same suite name fail preflight loudly.

A plain `main`-lane suite needs no header tag at all. Suites that need a non-default lane, dependency, timeout, runner or
variants declare it with a `// gate: ...` comment in the top 20 lines of the file:

- `lane=core | main | browser` (default `main`)
- `needs=EIDOVERSE_DIR | python3 | "python3 + cryptography"` (`lane=browser` implies Chromium + `EIDOVERSE_DIR`)
- `timeout=<seconds>` (positive integer override over the lane default: 180 s core/main, 300 s browser)
- `tail=<n>` (output lines printed on pass, default 1)
- `runner=bun-test` (runs via `test/harness/bun-runner.ts`)
- `meter=native` (runs with unscaled authority meter: deletes `EIDO_METER_SCALE` instead of setting it to `10`)
- `os=linux | darwin | win32` (or a comma list; default every OS): the OSes the gate runs it on. On any other OS the suite
  isn't in that OS's gate (its shards, its merge, `--manifest`), and the tally and the receipt list it as
  `<name>: not run on <os>: its // gate: os=…`, never as a pass. Its file still runs there by hand. For a suite whose
  subject is the same on every OS and whose cost is the runner's (video-probe: real media in a real browser, #499)
- `also=<suffix>:"<args>"` (repeatable: runs the file bare AND again as `<name>-<suffix>` with `<args>`)

Unknown keys, invalid values, or malformed/misplaced `gate:` comments anywhere in the file fail `--manifest` and preflight loudly. To list every discovered suite,
its lane, file, needs and timeout, run:

```sh
bun test/gate/run.ts --manifest
```

A newly gated suite should take about 30–60 s at most; over that, fold it into an existing suite, slim it, or cut what
doesn't pay for its time (nissa, 2026-12-02).
