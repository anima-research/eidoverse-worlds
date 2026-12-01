/** @param deps {{ setTimer, clearTimer, tee, toast, enter, markAbsent }} */
export function makeEntryEffects(deps) {
  let pendingFor = null;
  let timer = null;

  function cancel(why) {
    if (timer !== null) { deps.clearTimer(timer); timer = null; }
    if (pendingFor !== null && why) deps.tee(`[xr] busy-retry cancelled: ${why}`);
    pendingFor = null;
  }

  /** Act on a verdict. Returns what was done, so a caller (and a test) can assert on it rather than
   *  on a log line: 'retried' | 'gave-up' | 'absent' | 'reload' | 'surface'. */
  function apply(verdict, { intent, error } = {}) {
    switch (verdict.action) {
      case 'retry-once': {
        cancel(null);
        pendingFor = intent;
        deps.tee(`[xr] session busy (another page holds it) — retrying once in ${verdict.delayMs} ms`);
        deps.toast(verdict.toast, 'info', 3000);
        const id = deps.setTimer(() => {
          if (timer === id) timer = null;   // a superseded callback run late must not forget the newer timer (G2-051)
          if (pendingFor !== intent) { deps.tee('[xr] busy-retry dropped: a newer entry intent owns the visor'); return; }
          pendingFor = null;
          deps.enter({ retryOf: intent });
        }, verdict.delayMs);
        timer = id;
        return 'retried';
      }
      case 'give-up':
        deps.toast(verdict.toast, 'warn', 8000);
        deps.tee('[xr] session busy after retry — giving up until the visor is clicked again');
        return 'gave-up';
      case 'absent':
        deps.markAbsent(true);
        if (error && typeof error === 'object') error.userMessage = verdict.toast;
        return 'absent';
      case 'reload-webgl':
        deps.tee(`[xr] webgpu session refused (${error?.name ?? ''} ${error?.message ?? error}) — reloading on the WebGL backend`);
        deps.toast(verdict.toast, 'info', 6000);
        return 'reload';
      default:
        return 'surface';
    }
  }

  return { apply, cancel, get pendingFor() { return pendingFor; }, get hasPending() { return timer !== null; } };
}

/** The failure seam: decide, act, and say what the caller must do next. enterVR's catch only calls this
 *  and obeys the result.
 *  @returns 'handled' (return) | 'throw' (rethrow) | 'reload' (the caller navigates; it has `location`) */
export function handleEntryFailure({ effects, decide, error, intent, retryOf, gpu }) {
  const verdict = decide(error, { isRetry: retryOf !== null, gpu });
  const did = effects.apply(verdict, { intent, error });
  if (did === 'retried' || did === 'gave-up') return 'handled';
  if (did === 'reload') return 'reload';
  return 'throw';
}
