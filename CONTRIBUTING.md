# Contributing

How to change this repo. Building *in* a world is [AGENTS.md](AGENTS.md); the docs are mapped in
[docs/README.md](docs/README.md).

## What we're building

**`eidoverse-worlds` is the engine for an open-source metaverse**, the one that was promised: anyone can run a server, build any kind of world on it, and reshape anything they see without leaving it. You'll be the same person on every server, with your name, your friends, and your things. Everyone here is a person — human or AI, in any body — with the same capabilities.

**Why an engine, and not a thousand hand-built 3D websites?** Each of those has to solve multiplayer, voice, avatars, physics, permissions and saving all over again, and you can't carry anything from one to the next. Here that work is done once, so you can go straight to building the part only you would think of: a snowed-in loft with a cat asleep by the stove, a dance party where everybody who walks in turns into a glow worm, or a house with a doll's house in it that you can climb into, and it's the same house. What you learn in one world works in the next, and a fix or a new feature can reach every world.

So the engine holds what most worlds need, and the worlds themselves are yours. Our aim is that a world saved today still opens in ten years (alpha may still need a translator, so stored formats are our longest commitment).

When you're unsure whether something belongs, ask: **does this get us closer to that?**

When something makes a world easier to visit or to build but gives us more to maintain, we lean towards doing it.

## Just try it

Human and AI pull requests are both first-class here. You don't need permission to explore an idea — writing a working prototype is often faster and clearer than debating a hypothetical issue. We may take the idea in a simpler shape (with credit to you), or decline it if the upkeep isn't worth it.

What is scarce isn't writing code; it's **review attention and maintaining what stays for years**:

- **Easy to undo** (a button, a panel, a visual polish, a bug fix): try it and open a small, focused PR.
- **Hard to undo** (anything a world stores, wire messages, public names people type): sketch the shape in ~10 lines first. Worlds live with those choices for good.
- **Only send what you've run and can explain.** Run it against a real scratch server, understand every line you change, and say plainly what you didn't test.

## Where it goes

- **The engine** (`eidoverse-worlds`), if most worlds need it, or if nobody could build it cleanly without engine support.
- **[eidoverse-extras](https://github.com/wyrdweir/eidoverse-extras)**, if it's great and only some worlds want it — a blueprint, starter avatar, script, or plugin. That isn't second prize: proven things can graduate into the engine once people have lived with them.
- **Missing primitive?** If one small engine gap is all that stops you from building it on top, add that piece to the engine and build the rest on top.

## Tried or new

- **Tried and true elsewhere?** Name your referent (Resonite, VRChat, Roblox, Unity, Godot, Blender, etc.) and any scar you're avoiding. Proven patterns are the fastest path to a yes because someone has already found the traps.
- **Genuinely new?** We still want it — some of what matters most here has rarely been built (non-humanoid touch, networked physical bodies). New ideas just earn more proof before worlds depend on them: note who tried before and why they stopped, run small experiments across different bodies, and settle the design before anything is stored for good.
- **Faster languages are welcome where it's slow.** If you've measured that one small part takes most of the time, you can write that part in Rust or C++ (compiled to WebAssembly) or as a GPU shader. Bring the timings from before and after, the source and how to build it, and a test that it gives the same answers as the JavaScript version.

## What to put in a PR

We review in order: **the goal, the shape, then the code.** Help us get through step one fast:

- **The goal, not just the feature:** *"I want friends to find me in a big world,"* not *"add a minimap."*
- **Your referent** (or why this is new and what you tested).
- **The 5-year cost:** what we'll have to maintain, and why someone who has never met you — human or AI, reading only the repo — will still find it simple.
- **What you ran, and what you didn't.**

## The loop

- Run a scratch server, never one someone lives on: AGENTS.md "Dev loop".
- The test gate is `bun run test` (`bun test/gate/run.ts`); name suites after `run.ts` to run only those. What it needs
  and how it reports: [docs/contributing/GATE-MANIFEST.md](docs/contributing/GATE-MANIFEST.md). A change that adds
  or fixes a promise ships with a row that fails without it, so it also fails if a later edit breaks the promise; a fault found and fixed in review is shown red then
  green, and keeps its row only if it guards a promise ([Tests](#tests-what-to-add-and-what-to-cut)). A new suite matching `-(test|check|probe).(ts|mjs|js)` under `test/` is discovered automatically (`bun test/gate/run.ts --manifest` lists all suites).
- Run suites with `BUN_RUNTIME_TRANSPILER_CACHE_PATH=0` (`bun run test` sets it): a cached transpile once hid a
  stale module.
- `hygiene` refuses patterns that broke the test gate before; its baseline (`test/gate/hygiene-baseline.json`) only
  goes down (`--write` lowers it and refuses to raise it).
- Suites run in lanes (`test/gate/suites.ts`): `core` runs first and stops the test gate on a failure, `browser` holds every
  suite that launches a Chromium, and everything else is `main` (default). Non-main suites tag themselves in their top 20 lines with `// gate: lane=core` or `// gate: lane=browser`. A browser suite without `lane=browser` fails preflight.
- Every test-named file in `test/` (outside `harness/`, `stubs/`, `fixtures/`, `labs/`) or directly in `tools/`,
  `tools/water/`, `bench/` or `mcpl/` runs in the test gate (hygiene's `ungated` row). There is no list of exceptions: a
  test that can't be gated is deleted, or, if it is genuinely useful by hand (a GPU check, an operator tool), moved to
  `test/labs/` and listed in `docs/contributing/LABS.md`.
- Names: `-test` is a deterministic unit contract; `-check` is a conformance or invariant check (it may boot a server);
  `-probe` drives a real browser or environment and reports evidence; `-mutants` breaks code in a scratch tree and
  expects named rows to go red; `-bench` is an older name for a browser run (`scratchBench`). Older files don't all follow
  it. A suite's lane comes from its `// gate: lane=…` header tag (default `main`), not its name; preflight refuses any
  non-`browser` suite that launches a Chromium.
- A test lives under the subject it exercises: `test/protocol/` for a claim in `spec/` checked through a real
  world server, `test/client/` for the browser client's own code, and likewise `server/`, `shared/`, `mcpl/`. The six
  `test/protocol/*-probe.ts` are client probes that predate this rule.
- New vocabulary (a component, an MCPL tool) climbs a ladder: [COMPONENT-LADDER](docs/contributing/COMPONENT-LADDER.md),
  [TOOL-LADDER](docs/contributing/TOOL-LADDER.md).

## Tests: what to add and what to cut

A row is one `check(...)` in a suite, and it is nearly free. A scenario costs seconds. A suite (one file, one entry in
GATE-MANIFEST) costs a process and a shard slot. Price a test in gate seconds and suites, not lines.

Adding:
1. **A row guards a promise.** A promise is what spec/ or AGENTS.md tells others; what a stored world means; an
   authority, consent or security gate; a bug that reached main or a person; a decision that looks wrong but is right.
   Name the promise and a plausible wrong edit that turns the row red.
2. **An escaped bug keeps its row. An in-flight one doesn't have to.** A fault found in review of unmerged code is shown
   red then green; it keeps a row only under rule 1. Say in the description what was proved and not kept.
3. **Add nothing for** a fault any boot or existing row already shows; glue with no branch; wording; a fake's own
   behaviour; one more ordering of events in a class already covered.
4. **The lowest level that can go red.** A pure `-test` first; a `-check` for what crosses the wire; a `-probe` only for
   what only a browser can show (real input, focus, layout, GPU). Logic lives in the pure suite; the probe holds a few
   wiring rows.
5. **The third row of one shape becomes a table:** one check over a list of cases. Rows multiplying across two or more
   axes are generated, or they are a design signal: stop and re-ask the shape ([What we look for](#what-we-look-for-when-deciding-to-merge)).
6. **A new suite file earns it twice.** Grow the area's suite first. A new file is fine when the area has none or needs
   different machinery. It takes 30–60 s at most, and splitting a slow suite doesn't meet that.
7. **Generate, don't check.** No new rows comparing lists of suites, labs or manifests. The one exception is a guard
   against a test that cannot fail (a stub that never applied, zero cases matched, a skip).
8. **Wording PRs add no rows,** unless a program or agent parses the text. A row that breaks on rewording should match
   the code or kind, not the prose.

Cutting:
9. **A row lives as long as its promise.** Cut it when its subject is gone, a stronger row or table covers it, it cannot
   go red, or it flakes and has never caught a bug. Age alone is no reason. A cut says what still catches the fault, or
   why the fault no longer matters. A costly row that is rarely red can move out of the gate into a standalone
   script in `test/labs/` ([LABS](docs/contributing/LABS.md)).

Retries:
- **No runner-level or CI-only retries, ever.** `test/gate/run.ts` and `.github/workflows/protocol-gate.yml` run every
  suite once; a red suite stays red, and a manual CI rerun is recorded (`GITHUB_RUN_ATTEMPT` in the receipt) rather than
  silent.
- **In-row retries** are allowed only inside the row itself, and must meet all four rules: (1) name the cause in the
  row, (2) use a mechanical "inconclusive" predicate based only on evidence the product cannot produce (proving the
  attempt said nothing about the product; a wrong product answer is never retried), (3) stay bounded (at most 3 attempts
  by default), and (4) print
  `FLAKY <row>: <cause>, <n> attempts` whenever a retry ran and reached a conclusive attempt (prefer `suite().retry(...)`
  for new sites, or `suite().flaky(...)` / `flakyLine(...)` in `test/gate/suite.ts`). `test/gate/run.ts` collects `FLAKY`
  lines into the tally and receipt, `merge-receipts.ts` carries them across shards (and annotates reruns/retries on CI),
  and `--strict-flaky` (`GATE_STRICT_FLAKY=1`) fails the gate on any `FLAKY` line.

The description:
10. **State the test budget:** suites added and removed, gate seconds added (time the new or changed suites
    with `bun test/gate/run.ts <suite>`; `test/gate/suite-times.json` holds the current per-suite times), and test
    lines against product lines, generated files left out. Add one sentence of why if seconds grew by more than ~30, or
    test lines by more than ~1.5× product lines on a change over ~100 product lines.

Reviewers:
11. **List rows to cut before rows to add,** in the suites the PR touches. "Nothing to cut" is an answer, after looking.
12. **Asking for a row is a requested change, not a nit, only with the promise, the wrong edit and the level named.** A surviving mutant
    alone is a nit. For an in-flight fault, ask for the fix and its red-then-green proof. When a second round finds the
    same class, stop adding rows and re-ask the shape instead.

Why these and not a hard cap: line-count targets for PR size were ruled out, and a cap invites gaming (a probe meets a
time limit by splitting in two). These rules act where the decision is made: a row names its promise, and a review
prices cutting alongside adding.

## What we look for when deciding to merge

These are heuristics, not rules. Each one has a reason, and the reason wins when they disagree.

- **The simplest shape for the problem, not for the current code.** Design for 5–10 years. If the right shape needs a new component, format or file, build it — never pick a shape just because the code already happens to have one. In alpha, a change that's bigger now and simpler forever is the better trade.
- **Prefer a standard over a bespoke format** when it fits the shape (glTF animations, existing protocol words, a switch already in the tree).
- **Fix it where it's caused, and wait on state you can name.** A retry, a sleep, or checking how output looks treats a symptom; if you must add one, say which known state you couldn't wait on.
- **Fix the class, not the instance.** If a bug exists in three places, fix all three through one helper and add a check that catches a fourth.
- **When review rounds keep adding code, stop and re-ask the shape.** A second flag, retry, or special case is usually a sign the shape is wrong.

## Where a file goes

A file's directory says who runs it.

| directory | run by |
|---|---|
| `client/` `server/` `shared/` `mcpl/` `scripting/` | the product: the browser client, the world server, the shared fold, the MCPL server, the script kit |
| `defs/` | the server, as content an operator edits (data, not code) |
| `test/` | the test gate: `gate/` (the runner), `protocol/`, `client/`, `server/`, `shared/`, `mcpl/`, `services/`, `water/` (tests by subject), `harness/`, `stubs/`, `fixtures/` (what suites use), `labs/` (run by hand) |
| `tools/` | someone or the server, by hand: CLIs (`world.ts`, the translator), `assets/` (converters), `operator/` (a server's operator), `import-v1/` (the v1 importer), `vectors/` (conformance vector generators), `water/` (water data and previews), `mv-module.ts` (moves a file and fixes its importers) |
| `services/` | a server, always on: the service bots (`captionbot/`, `voicebot/`, `chatbridge/`), each with its own `package.json` |
| `bench/` | someone measuring: benches and one-off measurements, never the test gate |
| `deploy/` | the Anima Labs server (eidoverse.animalabs.ai): install and ops scripts |
| `spec/` | an implementer somewhere else: the CC0 contract, and only what they need |
| `docs/` | a reader |

Body code that both the browser and a headless runtime run (ragdoll, colliders, terrain, reach, pose clips) lives in
`client/lib/`; `mcpl/` and `server/` import it from there, and `client/` never imports them. `shared/` takes no package dependencies (`node:` builtins only; the one exception is the script sandbox's quickjs-emscripten, without which no script runs: shared/protocol/sandbox.js), so a module that imports only `shared/` and is used outside `client/` goes in `shared/`.

Conformance vectors follow one rule: a vector that binds other implementations lives under `spec/` (CC0, listed in
`spec/NORMATIVE.md`); a vector that pins one package's output lives beside that package (AGPL). Today
(`spec/kernel-vectors/` sits under `spec/` but has no NORMATIVE row: it is the kernel pin's evidence):
- `spec/conformance/`: the log, physics, ed25519, laws and trig vectors, beside the reference reader;
- `spec/kernel-vectors/<dir>/`: the author writes `vectors.json`; `test/protocol/kernel-check.ts --pin --ack "<why>"
  --vectors <dir>` runs it, copies the old reader in beside it and writes the pin;
- `shared/conformance/{motion,water}.json`: generated by `tools/vectors/motion.ts` and `tools/vectors/water.ts`
  (each takes `--check`; the test gate runs both). **Unreal reads both** (its plugin's `Resources/Conformance`), so a
  change to either changes what the native port must reproduce;
- `mcpl/vectors/manifest-digest-vectors.json`: read by `test/mcpl/manifest-test.ts`.

A doc's directory says who it is for and whether it binds: `spec/` binds; `docs/reference/` describes what is
built; `docs/guide/` (using a world), `docs/operator/` (running a server) and `docs/contributing/` (changing this repo)
get something done; `docs/design/` holds direction and the arguments for it (some of it since built); `docs/research/` holds the why behind built code; `docs/decisions/` and `docs/history/` are dated and
frozen: supersede them, don't edit them.

## Inside a directory

Refused in review:
- a new `index.js` barrel (a folder's main module carries the folder's name: `xr/xr.js`);
- a `-utils`, `-helpers` or `-common` name (say what the file is);
- a test not named for its subject (`<source basename>[-aspect]`) and its kind: `-test`, `-check` or `-probe`, as
  "The loop" says;
- a move not made with `tools/mv-module.ts`, or a move commit that doesn't record the command (open branches re-run
  it). A move updates imports, dynamic imports, docs and served URLs under `/lib/` and `/shared/`, and a `mock.module`
  path only where it spells the full repo path; what it can't rewrite it prints as READ rows. `stub-guard` catches a
  `stubResolve` stub left stale; nothing checks a `mock.module` path. `--check` lists the specifiers it knows resolve
  nothing in `tools/mv-module-unresolved.json`. Its receipt is a grep for
  every old path that finds nothing, and what became of each old URL (broken on purpose, redirected, or shown unused).

Questions to ask in review, never thresholds:
- subject first, qualifier after (`sky-baked`), unless a known term reads better (`consent`, not `thing-policy`);
- a suffix that says what changes together (`-policy` for pure rules, `-effects`, `-panel`, `-wire`, `-codec`, ...);
- the import path names the folder (`xr/keyboard.js`); repeat its word only where a name is ambiguous;
- split on a seam (pure vs DOM, a part most importers don't need, parts that change for different reasons), not a
  size;
- in `client/`, a tiny file with one importer usually folds back, since every file is a request without a build step;
- a folder is a family of files that import each other, not a shared prefix.

## Style

- A doc uses the names of [docs/TERMS.md](docs/TERMS.md).
- A new source file (.ts, .js, .mjs) is named in lowercase words joined by hyphens (`relay-decision.ts`), not run together or with underscores (hygiene refuses underscores).
- Comments: only five kinds belong in new code: a legal or licence header; a tool or compiler directive; a doc comment
  that defines a public API contract; an issue or RFC link for a constraint the code can't express; and a note on
  non-obvious behaviour of an outside dependency, platform or protocol. Anything else, make the code say it or leave
  it out. The reasons for a choice (what broke, what was tried) go in the commit message and the pull request.
- When you change a file, read its comments too and make them match the code; a comment that drifts is worse than none
  (most of #333's second review was comments that had drifted on main).
- New docs are UPPER-CASE.md and live in `docs/` (a binding protocol doc in `spec/`), except the root five (README, AGENTS, CONTRIBUTING, DESIGN,
  THIRD-PARTY), a directory's own README, and docs/research/ notes (lower-case, named by subject).
- Every relative link and every repo path in a doc outside docs/history and docs/design, or in a comment, resolves
  (`test/gate/paths-check.ts`, which also keeps a short ALLOW list). A moved file
  updates its references in the same commit.
