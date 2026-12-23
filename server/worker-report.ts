import { ROOT } from "./config.ts";
import { disposable } from "./disposable.ts";

/** Read a stream to its end, keeping the first `cap` bytes (or with `tail` the last `cap`, in whole chunks); always draining, so the writer never blocks. */
async function drain(stream: ReadableStream<Uint8Array>, cap: number, tail = false): Promise<{ text: string; over: boolean }> {
  const parts: Uint8Array[] = [];
  let kept = 0, over = false;
  const reader = stream.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      if (tail) {
        parts.push(value); kept += value.length;
        while (parts.length > 1 && kept - parts[0].length >= cap) kept -= parts.shift()!.length;
      } else if (kept < cap) {
        const take = value.subarray(0, cap - kept);
        parts.push(take); kept += take.length;
        if (take.length < value.length) over = true;
      } else over = true;
    }
  } catch { }
  return { text: Buffer.concat(parts).toString("utf8"), over };
}
function raceTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  const timer = new Promise<T>((r) => { t = setTimeout(() => r(fallback), ms); });
  return Promise.race([p, timer]).finally(() => clearTimeout(t));
}

export type WorkerLimits = { timeoutMs: number; graceMs: number; maxOut: number };
/** What a one-shot worker reports: the last whole line of its stdout, as JSON. Stopped at `timeoutMs`, killed `graceMs` later; with `early`, what
 *  it said before it was ended stands. `what` names the job in an error ("the check"), `tag` and `subject` in the log. */
export async function workerReport(args: string[], { timeoutMs, graceMs, maxOut }: WorkerLimits, { what, tag, subject, early = false }: { what: string; tag: string; subject: string; early?: boolean }): Promise<any> {
  const proc = Bun.spawn(disposable([process.execPath, ...args]), { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
  const out = drain(proc.stdout as ReadableStream<Uint8Array>, maxOut);
  const err = drain(proc.stderr as ReadableStream<Uint8Array>, 8 << 10, true);
  let stopped = false;
  const term = setTimeout(() => { stopped = true; try { proc.kill("SIGTERM"); } catch { } }, timeoutMs);
  const kill = setTimeout(() => { try { proc.kill("SIGKILL"); } catch { } }, timeoutMs + graceMs);
  const exited = await raceTimeout(proc.exited.then(() => true), timeoutMs + 2 * graceMs, false);
  clearTimeout(term); clearTimeout(kill);
  if (!exited) console.warn(`[${tag}] worker ${proc.pid} for ${subject} did not exit after SIGKILL — abandoned`);
  if (!exited || (stopped && !early)) throw new Error(`${what} timed out`);
  const [o, e] = await Promise.all([
    raceTimeout(out, graceMs, { text: "", over: true }),
    raceTimeout(err, graceMs, { text: "", over: false })]);
  if (o.over) throw new Error(`${what}'s output was not a report`);
  const said = o.text.trim().split("\n");
  for (const line of early ? said.slice(-2).reverse() : said.slice(-1)) { try { return JSON.parse(line); } catch { } }
  if (e.text.trim()) console.warn(`[${tag}] ${subject}: ${JSON.stringify(e.text.trim().split("\n").slice(-3).join(" | "))}`);
  throw new Error(stopped ? `${what} timed out` : `${what} failed`);
}
