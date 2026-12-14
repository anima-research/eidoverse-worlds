// gate: lane=browser timeout=1010 tail=14 chrome=fresh
// test/harness/client-tools-check.ts — every test file loads cleanly (test/harness/run-client.ts --import-only --skip-suites --strict-env).
process.argv.push("--import-only", "--skip-suites", "--strict-env");
await import("./run-client.ts");
