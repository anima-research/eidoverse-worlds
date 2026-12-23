/** `cmd` at oom_score_adj 1000 on Linux, by exec, so the kernel kills it before the server (docs/research/service-hardening.md). */
export function killFirstOnOom(cmd: string[]): string[] {
  return process.platform === "linux" ? ["/bin/sh", "-c", 'echo 1000 2>/dev/null >/proc/self/oom_score_adj; exec "$@"', "sh", ...cmd] : cmd;
}
