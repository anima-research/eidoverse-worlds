// test/gate/suite.ts: the one scaffold a protocol suite counts its rows with: `ok   `/`FAIL ` lines, --only, the
// `[tag] N passed, M failed` summary run.ts reads, exit 1 on any fail or when no row ran. Usage: const { ok, check, done } = suite("x-check").
//   --only A1,B2   a row whose first word is a row id (A1, SH2, D6b) is printed and counted only if named (its case still
//                  executes unless the suite skips it with runs(id, …)); a row with no id counts whenever it runs. A named id
//                  that no row reached fails the run (no such row, or a guard that doesn't list it). runs(ids…) is true when
//                  --only names any of them, so a block holding several rows asks for all; runs() names none: the full run only
//   --verbose      a passing row prints its detail too
//   RED=C5         red("C5") is true: a suite's documented self-mutation of one row
import fs from "node:fs";
const argv = process.argv.slice(2);
const at = argv.indexOf("--only");
export const only: string[] | null = at >= 0 ? (argv[at + 1] ?? "").split(",").filter(Boolean) : null;
// a row id is a capital, then capitals/digits (dash-joined groups allowed) with at least one digit, then an optional suffix: N1, SH2, D6b, H2-P1a, IM-I1
const ID = /^[A-Z][A-Z0-9]*(?:-[A-Z][A-Z0-9]*)*\d[A-Za-z0-9-]*$/;
export const rowId = (what: string) => { const t = String(what).trimStart().split(/\s/)[0]?.replace(/[:,]$/, "") ?? ""; return ID.test(t) ? t : null; };
export const runs = (...ids: string[]) => !only || ids.some((id) => only.includes(id));
const verbose = argv.includes("--verbose");

export type Opts = {
  quiet?: boolean;
  cap?: number;
  ignoreOnly?: boolean;
  print?: (kind: "ok" | "fail" | "na", what: string, detail: string) => void;
  onFail?: () => void;
};
/** Canonical countable line for an in-row retry after a named inconclusive attempt (run.ts collects these into tally+receipt). */
export const flakyLine = (id: string, cause: string, attempts: number): string =>
  `FLAKY ${id}: ${cause}, ${attempts} attempt${attempts === 1 ? "" : "s"}`;

/** Why a POSIX file-mode row can't apply here, or null where modes exist. */
export const NO_MODES = process.platform === "win32" ? "Windows has no POSIX file modes (stat says 666 for any writable file); the file is only as private as its directory's ACL" : null;
export function suite(tag: string, o: Opts = {}) {
  let pass = 0, fail = 0, nas = 0;
  const activeOnly = o.ignoreOnly ? null : only;
  const activeRuns = (...ids: string[]) => !activeOnly || ids.some((id) => activeOnly.includes(id));
  const seen = new Set<string>();   // each row's first word that reached ok/na: an id --only names and no row reached fails the run
  const first = (what: string) => String(what).trimStart().split(/\s/)[0]?.replace(/[:,]$/, "") ?? "";   // also a suite's own id with no digit (OLD, BA)
  const cap = o.cap ?? 400;
  const fmt = (d: unknown) => (typeof d === "string" ? d : JSON.stringify(d) ?? String(d)).slice(0, cap);
  const ok = (cond: unknown, what: string, detail?: unknown): void => {
    const id = rowId(what); if (id && !activeRuns(id)) return; seen.add(first(what));
    const d = detail === undefined || detail === "" ? "" : fmt(detail);
    if (cond) {
      pass++;
      if (o.print) o.print("ok", what, d);
      else if (verbose) console.log(`ok   ${what}${d ? ` — ${d}` : ""}`);
      else if (!o.quiet) console.log(`ok   ${what}`);
    } else {
      fail++;
      o.onFail?.();
      if (o.print) o.print("fail", what, d);
      else console.log(`FAIL ${what}${d ? ` — ${d}` : ""}`);
    }
  };
  /** A row that can't apply on this host: printed and counted as not applicable, never as a pass. */
  const na = (what: string, why: string): void => {
    const id = rowId(what); if (id && !activeRuns(id)) return; seen.add(first(what)); nas++;
    if (o.print) o.print("na", what, why);
    else console.log(`n/a  ${what} — ${why}`);
  };
  /** A row this host can't observe, said as the gate's `OPTIONAL <id>: <why>` line (run.ts lists them): accounted for, never counted. */
  const optional = (id: string, why: string): void => { if (!activeRuns(id)) return; seen.add(id); console.log(`OPTIONAL ${id}: ${why}`); };
  /** An in-row retry ran after a named inconclusive attempt: always printed as `FLAKY <id>: <cause>, <n> attempts` for run.ts to tally. */
  const flaky = (id: string, cause: string, attempts: number): void => { console.log(flakyLine(id, cause, attempts)); };
  /** Run `fn(attempt)` up to `max` times (clamped to 1..3, default 3) while `inconclusive(r)` holds; prints `FLAKY` on recovery, or fails by name when every attempt is inconclusive. */
  const retry = async <T>(id: string, cause: string, opts: { max?: number; inconclusive: (r: T) => boolean }, fn: (attempt: number) => T | Promise<T>): Promise<T> => {
    const raw = opts.max ?? 3;
    const max = Number.isFinite(raw) ? Math.max(1, Math.min(3, Math.trunc(raw))) : 3;
    let res!: T;
    for (let attempt = 1; attempt <= max; attempt++) {
      res = await fn(attempt);
      if (!opts.inconclusive(res)) { if (attempt > 1) flaky(id, cause, attempt); return res; }
    }
    ok(false, `${id}: inconclusive on all ${max} attempts (${cause})`, res);
    return res;
  };
  return {
    ok, optional, flaky, retry,
    check: (what: string, cond: unknown, detail?: unknown): void => ok(cond, what, detail),
    na,
    /** `file`'s POSIX mode is `want`; not applicable where there are no modes (NO_MODES). */
    mode: (what: string, file: string, want: number): void => {
      if (NO_MODES) return na(what, NO_MODES);
      const got = fs.statSync(file).mode & 0o777; ok(got === want, what, got.toString(8));
    },
    only: activeOnly, runs: activeRuns,
    red: (id: string) => (process.env.RED ?? "") === id,
    get pass() { return pass; }, get fail() { return fail; }, get nas() { return nas; },
    // the summary line and the exit: 1 on any failed row, when no row ran (a filter or a skip left nothing), when a row
    // --only names never ran (no such row, or a guard that doesn't list it), or when the suite says so (red: e.g. nothing was read)
    done(note = "", red = false): never {
      const none = pass + fail + nas === 0, missed = (activeOnly ?? []).filter((id) => !seen.has(id));
      if (none) console.log(`FAIL ${activeOnly ? `--only ${activeOnly.join(",")}: ` : ""}no row ran`);
      if (missed.length) console.log(`FAIL --only ${missed.join(",")}: named, but no row with that id ran`);
      console.log(`[${tag}] ${pass} passed, ${fail} failed${nas ? `, ${nas} not applicable` : ""}${note}`);
      process.exit(fail || red || none || missed.length ? 1 : 0);
    },
  };
}
