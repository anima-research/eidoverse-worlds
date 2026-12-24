// test/protocol/motion-vectors-check.ts — shared/conformance/motion.json still matches shared/motion-eval.js (tools/vectors/motion.ts --check).
process.argv.push("--check");
await import("../../tools/vectors/motion.ts");
