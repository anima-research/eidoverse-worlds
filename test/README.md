# test

Every suite runs through the gate, not `bun test` (which finds nothing here: suites are plain scripts).

- **Run:** `bun run test` for everything, `bun run test <suite> <suite>` for some. `bun test/gate/run.ts --manifest` lists every discovered suite.
- **Names:** see CONTRIBUTING's suffix rule (`-test`, `-check`, `-probe`). The filename IS the suite name (`-(test|check)` stripped; `-probe` kept). A suite's lane defaults to `main`; core and browser suites declare `// gate: lane=core` or `// gate: lane=browser` in their top 20 lines, and the gate refuses any suite that launches a Chromium without `lane=browser`.
- **Layout:** each directory mirrors what it tests (`client/`, `server/`, `shared/`, `mcpl/`, `protocol/`, `services/`, `water/`). `harness/` and `stubs/` are shared helpers, `fixtures/` is data, `labs/` holds experiments outside the gate, `gate/` is the runner itself.
- **A new suite** matching `-(test|check|probe).(ts|mjs|js)` under `test/` is discovered automatically by `test/gate/suites.ts`. Every test-named file must be gated (or reached by a suite); a manual check that isn't a test goes in `test/labs/` (see `docs/contributing/LABS.md`), and anything else is deleted.
- **Watch it fail.** A suite that can't go red proves nothing; several here carry `--mutants` arms that break the code on purpose and must fail.
