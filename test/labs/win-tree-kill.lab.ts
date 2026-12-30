// Does Windows' `taskkill /T` kill a stranger? By hand, on Windows only; it's in no lane (about 15 s, and some 25,000 short threads).
//   bun test/labs/win-tree-kill.lab.ts [reuses wanted, default 3]
//
// Windows reuses process ids and never updates a parent id, so an old process can name a new one as its parent. Our own walk
// (server/proc-group.ts childrenOf) leaves such a stranger out by its start time. killSuite and killSuiteAtExit also run
// `taskkill /T`, which finds the tree by itself. This asks it: orphans are left naming a parent that has exited, processes are
// started until Windows gives one of them that parent's id, and that one is tree-killed.
// Windows 10 (19045, taskkill 10.0.19041.1), 2026-12-29: 3 of 3 strangers were spared.
// Windows 11 (26300.10251), 2026-12-29, run by hesperus: 3 of 3 again.
//
// Exit: 0 every stranger was spared, 1 one was killed, 2 no answer (no id came round, or a control failed).
// It kills only what it started: an id that any other process names as its parent is left alone.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { kernelTable, suiteMembers, type Row } from "../../server/proc-group.ts";
import { pause } from "../gate/wait.ts";

if (process.platform !== "win32") { console.log("Windows only"); process.exit(2); }
const { dlopen, FFIType: T, ptr } = require("bun:ffi");
const k = dlopen("kernel32.dll", {
  CreateProcessW: { args: [T.ptr, T.ptr, T.ptr, T.ptr, T.i32, T.u32, T.ptr, T.ptr, T.ptr, T.ptr], returns: T.i32 },
  CreateThread: { args: [T.ptr, T.u64, T.u64, T.ptr, T.u32, T.ptr], returns: T.u64 },
  GetModuleHandleW: { args: [T.ptr], returns: T.u64 }, GetProcAddress: { args: [T.u64, T.ptr], returns: T.u64 },
  TerminateProcess: { args: [T.u64, T.u32], returns: T.i32 }, WaitForSingleObject: { args: [T.u64, T.u32], returns: T.u32 }, CloseHandle: { args: [T.u64], returns: T.i32 },
}).symbols;
const wide = (s: string) => ptr(Buffer.from(s + "\0", "utf16le"));
const SUSPENDED = 0x4, DETACHED = 0x8, NO_WINDOW = 0x08000000;
/** Starts `cmd` and closes our handles to it (unless `keep`): an id isn't free while anybody holds a handle, and Bun's spawn keeps one. */
function start(cmd: string, flags: number, keep = false): { pid: number; handle: bigint } {
  const si = new Uint8Array(104), pi = new Uint8Array(24), out = new DataView(pi.buffer); new DataView(si.buffer).setUint32(0, 104, true);
  if (!k.CreateProcessW(null, wide(cmd), null, null, 0, flags, null, null, ptr(si), ptr(pi))) throw new Error(`could not start ${cmd}`);
  k.CloseHandle(out.getBigUint64(8, true)); const handle = out.getBigUint64(0, true); if (!keep) k.CloseHandle(handle);
  return { pid: out.getUint32(16, true), handle };
}
const IDLE = `${process.env.SystemRoot}\\System32\\PING.EXE -n 120 127.0.0.1`, SELF = `"${process.execPath}" "${fileURLToPath(import.meta.url)}"`;

// the parent's part: start one idle child with no console, then exit (leaving an orphan) or stay (a real tree). A console shared
// with its child would keep the parent's id taken for as long as the child lives
if (process.argv[2] === "--parent") { start(IDLE, DETACHED); if (process.argv[3] !== "stay") process.exit(0); setInterval(() => {}, 1000); await new Promise(() => {}); }

const table = (): Row[] => { const t = kernelTable(); if (!t) throw new Error("the kernel gave no process table"); return t; };
const still = (rows: Row[]) => { const t = table(); return rows.filter((r) => t.some((x) => x.pid === r.pid && x.born === r.born)); };
const treeKill = async (pid: number) => { const r = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { encoding: "utf8" }); await pause("a killed process leaves the table a moment later", 400); return r.status; };
const end = (code: number, why: string): never => { console.log(why); process.exit(code); };

// control: it kills a real child that has no console, as the orphans have none
const parent = start(`${SELF} --parent stay`, NO_WINDOW); await pause("the parent starts its child", 1200);
const real = table().filter((r) => r.ppid === parent.pid), status = await treeKill(parent.pid);
if (!real.length || status !== 0 || still(real).length) end(2, `control failed: ${real.length} real children, taskkill exit ${status}, ${still(real).length} left`);
console.log(`control: a real tree (${real.length} under the root) is killed whole`);

// ids come from one queue, for threads too: a thread that exits at once moves it on cheaply. The markers go in just ahead of the parents
const exitThread = k.GetProcAddress(k.GetModuleHandleW(wide("kernel32.dll")), ptr(Buffer.from("ExitThread\0"))), tid = new Uint32Array(1);
const threadId = () => { const h = k.CreateThread(null, 0n, exitThread, null, 0, ptr(tid)); if (!h) throw new Error("no thread"); k.WaitForSingleObject(h, 1000); k.CloseHandle(h); return tid[0]; };
const claimed = new Set(table().map((r) => r.ppid)), markers = new Set(Array.from({ length: 40 }, threadId)), parents: number[] = [];
for (let i = 0; i < 40; i++) { parents.push(start(`${SELF} --parent`, NO_WINDOW).pid); if (i % 5 === 4) await pause("five parents at a time, not forty at once", 350); }
await pause("the last parents exit", 1500);
const t0 = table(), orphans = new Map<number, Row[]>(), mine = t0.filter((r) => parents.includes(r.ppid) && !claimed.has(r.ppid));
for (const r of mine) if (!t0.some((x) => x.pid === r.ppid)) orphans.set(r.ppid, [...(orphans.get(r.ppid) ?? []), r]);
console.log(`${orphans.size} parents have exited, each leaving an orphan that still names it`);

const want = Number(process.argv[2] ?? 3), until = Date.now() + 40_000; let spared = 0, killed = 0, left = 0;
try {
  while (spared + killed < want && Date.now() < until) {
    if (left-- <= 0) { for (let n = 1; Date.now() < until; n++) { if (markers.has(threadId()) && n > 500) break; if (n % 2000 === 0) await pause("let the machine breathe", 1); } left = 3000; }
    const p = start(IDLE, NO_WINDOW | SUSPENDED, true), old = orphans.get(p.pid), t = old ? table() : [], naming = t.filter((r) => r.ppid === p.pid);
    if (old && naming.length && naming.every((r) => old.some((o) => o.pid === r.pid && o.born === r.born))) {
      const walk = suiteMembers(p.pid, t, "win32"), code = await treeKill(p.pid), alive = still(naming).length === naming.length;
      alive ? spared++ : killed++; orphans.delete(p.pid);
      console.log(`id ${p.pid} came round; ${naming.map((r) => r.pid)} still names it: taskkill /T (exit ${code}) ${alive ? "spared" : "KILLED"} it, our walk ${naming.some((r) => walk.includes(r.pid)) ? "TAKES" : "leaves"} it`);
    } else k.TerminateProcess(p.handle, 0);
    k.CloseHandle(p.handle);
  }
} finally { for (const r of still(mine)) try { process.kill(r.pid); } catch { /* it ended by itself */ } }
if (killed) end(1, `taskkill /T kills strangers: ${killed} of ${spared + killed}`);
if (!spared) end(2, "no answer: no parent's id came round in 40 s");
end(0, `taskkill /T spares strangers older than the process that has their parent's id: ${spared} of ${spared}`);
