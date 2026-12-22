import fs from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { vmRun } from "./sandbox.js";

const [inPath, outPath] = process.argv.slice(2);
const out = fs.openSync(outPath, "w"), inp = fs.openSync(inPath, "r");
const buf = Buffer.alloc(1 << 16), sd = new StringDecoder("utf8"); let pending = "";
function readLine() {
  for (;;) { const i = pending.indexOf("\n"); if (i >= 0) { const l = pending.slice(0, i); pending = pending.slice(i + 1); return l; }
    let n; try { n = fs.readSync(inp, buf, 0, buf.length, null); } catch { return null; }
    if (n === 0) return null; pending += sd.write(buf.subarray(0, n)); }
}
// its own CPU time, which every OS reports (process.cpuUsage): the parent reads it to tell a starved run from a slow one
const cpu = () => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; };
function write(obj) { const b = Buffer.from(JSON.stringify(obj) + "\n"); let o = 0; while (o < b.length) o += fs.writeSync(out, b, o); }
const delay = Number(process.env.EIDO_SANDBOX_TEST_DELAY ?? 0); if (delay > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
write({ ready: true });
for (;;) {
  const line = readLine(); if (line === null) process.exit(0);
  let job; try { job = JSON.parse(line); } catch { process.exit(1); }
  write({ go: true, cpu: cpu() });
  const call = (q) => { if (q.length > job.max) return JSON.stringify({ err: `that call is ${q.length} characters, more than the ${job.max} a call can pass to the world; send less in one call, such as a smaller value or fewer ops`, name: "WorldError" });
    write({ h: q }); const r = readLine(); if (r === null) process.exit(0); return r; };
  const done = vmRun(job.text, job.input, job.event, job.limits, call); write({ done, cpu: cpu() });
}
