// test/protocol/water-vectors-check.ts — shared/conformance/water.json still matches shared/water.js (tools/vectors/water.ts --check).
process.argv.push("--check");
await import("../../tools/vectors/water.ts");
