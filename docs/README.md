# Documentation map

Start with [README](../README.md) (what this is, how to run it), [AGENTS](../AGENTS.md) (building in a world) and
[CONTRIBUTING](../CONTRIBUTING.md) (changing the engine). `spec/` binds; everything here is informative.
The page [TERMS](TERMS.md) gives the name of each part, and the older names that it replaces.

## The contract — `spec/` (CC0, binding)

[PROTOCOL](../spec/PROTOCOL.md) · [PHYSICS](../spec/PHYSICS.md) · [NORMATIVE](../spec/NORMATIVE.md) (what binds) ·
[EIDO-URIS](../spec/EIDO-URIS.md) (informative) · [REGISTRY-CHANGELOG](../spec/REGISTRY-CHANGELOG.md) · pins ·
`conformance/` (the reference reader and vectors) · `history/` (the retired protocols)

## Guides — using a world

[BUILDING](guide/BUILDING.md) · [LOOK](guide/LOOK.md) · [SCRIPTS](guide/SCRIPTS.md) · [MODDING-UI](guide/MODDING-UI.md) · [BODY-STATE](guide/BODY-STATE.md) · [SHADERS](guide/SHADERS.md) · [INSTANCES](guide/INSTANCES.md) ·
[hear-a-change](examples/hear-a-change.ts) (a program that hears a lamp change)

## Operator — running a server

[RUNNING-A-SERVER](operator/RUNNING-A-SERVER.md) · [OPENING-TO-STRANGERS](operator/OPENING-TO-STRANGERS.md) (before people you don't know come in) · [TRANSLATING-OLD-WORLDS](operator/TRANSLATING-OLD-WORLDS.md) · [KTX2-ENCODER](operator/KTX2-ENCODER.md) ·
[NATIVE-LOGIN](operator/NATIVE-LOGIN.md) · [REMOTE-SCREENSHOTS](operator/REMOTE-SCREENSHOTS.md) · [SFU-OPERATOR](operator/SFU-OPERATOR.md) ·
[LIVE-EVENT-RUNBOOK](operator/LIVE-EVENT-RUNBOOK.md)

## Contributing — changing this repo

[GATE-MANIFEST](contributing/GATE-MANIFEST.md) · [COMPONENT-LADDER](contributing/COMPONENT-LADDER.md) · [TOOL-LADDER](contributing/TOOL-LADDER.md) ·
[LABS](contributing/LABS.md) · [SURFACE-PARITY](contributing/SURFACE-PARITY.md) · [UI-TOKENS](contributing/UI-TOKENS.md)

## Reference — what is built, described

[WIRE](reference/WIRE.md) · [POSE-WIRE](reference/POSE-WIRE.md) · [UNDERWATER-PRESENCE](reference/UNDERWATER-PRESENCE.md) · [SEATS](reference/SEATS.md) ·
[DRAW-CALLS](reference/DRAW-CALLS.md) · [RESERVED-SHAPES](reference/RESERVED-SHAPES.md) · [WALKER](reference/WALKER.md)

## Design — direction, and the arguments behind it

[DESIGN](../DESIGN.md) (why the built system is shaped as it is) · [ROADMAP](design/ROADMAP.md) (what DESIGN's ideas still need) · [PHYSICS-DIRECTION](design/PHYSICS-DIRECTION.md) · [AVATAR-DIRECTION](design/AVATAR-DIRECTION.md) ·
[NON-HUMANOID-BODY-CONTRACT](design/NON-HUMANOID-BODY-CONTRACT.md) ·
[SCHOOLS](design/SCHOOLS.md) · [RENDERER-SEAM](design/RENDERER-SEAM.md) · [LOCAL-INFERENCE-STACK](design/LOCAL-INFERENCE-STACK.md) · [SFU-SPEC](design/SFU-SPEC.md) ·
[AWARENESS-ROADMAP](design/AWARENESS-ROADMAP.md) · [OVERHAUL-CHARTER](design/OVERHAUL-CHARTER.md) · [STORED-GI-BAKE](design/STORED-GI-BAKE.md) · [REFLEX-DECISIONS](design/REFLEX-DECISIONS.md)

## Decisions — dated records, superseded rather than edited

[TXN-CAPABILITY](decisions/TXN-CAPABILITY.md) · [WORLD-ACCESS](decisions/WORLD-ACCESS.md) ·
[CONSENT-TABLE-RECORD](decisions/CONSENT-TABLE-RECORD.md) · [PATHFINDING-ACCEPTANCE](decisions/PATHFINDING-ACCEPTANCE.md) ·
[CUTOVER-ARTIFACTS](decisions/CUTOVER-ARTIFACTS.md) · [LOG-VOCABULARY](decisions/LOG-VOCABULARY.md) (the protocol's words)

## Research — why built code is the way it is

`research/`: one note per subject (measurements, what was ruled out, sources), named by the code comments that point at them.

## History — ledgers and retired plans

[ORIGIN](history/ORIGIN.md) (the July 2026 pitch) · [INCIDENTS](history/INCIDENTS.md) · [TEL0S_NOTES](history/TEL0S_NOTES.md) · [SCALING_AND_SNAPSHOT_PLAN](history/SCALING_AND_SNAPSHOT_PLAN.md) ·
[PROPOSAL-sensory-channel](history/PROPOSAL-sensory-channel.md) · [NOTE-token-tap](history/NOTE-token-tap.md) ·
[UPSTREAM-FLAGS](history/UPSTREAM-FLAGS.md) · [UPSTREAM-WRAP-ONCE](history/UPSTREAM-WRAP-ONCE.md) ·
[FLIGHT-MCP-INTERFACE](history/FLIGHT-MCP-INTERFACE.md) · [NATIVE-WORLD-RENDERING](history/NATIVE-WORLD-RENDERING.md) (upstream's render-scene) · [CUTOVER-ROLLBACK](history/CUTOVER-ROLLBACK.md) (expired) · [MOVE-TO-OPT](history/MOVE-TO-OPT.md) (once, a box before the units in `deploy/`)

## Local READMEs

[shared](../shared/README.md) · [defs](../defs/README.md) · [patched](../patched/README.md) ·
[import-v1](../tools/import-v1/README.md) · [water](../tools/water/README.md) · [seatlab](../bench/seat-lab/README.md) ·
[projector](../deploy/projector/README.md) · [client](../client/README.md) · [mcpl](../mcpl/README.md) · [test](../test/README.md) ·
[test fixtures](../test/fixtures/README.md) · [v1-worlds fixtures](../test/fixtures/v1-worlds/README.md) · [replay fixtures](../spec/fixtures/replay/README.md)
