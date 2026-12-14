/** `cmd`, run so the kernel kills it, not the server, when the unit's cgroup runs out of memory: on Linux it raises its own
 *  oom_score_adj to 1000 (no privilege needed; a failed write is silent) and execs, so the pid, signals, stdin and process
 *  group are the child's. /bin/sh by absolute path: PATH may hold no shell. Elsewhere `cmd` as it is. */
export function disposable(cmd: string[]): string[] {
  return process.platform === "linux" ? ["/bin/sh", "-c", 'echo 1000 2>/dev/null >/proc/self/oom_score_adj; exec "$@"', "sh", ...cmd] : cmd;
}
