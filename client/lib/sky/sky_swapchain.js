export const SHOWN_UNKNOWN = '?';

export function makeSwapChain({ inner, want, api, log = () => {} }) {
  let chain = Promise.resolve(), shown = null;
  function swap(from) {
    if (shown == null) shown = from;
    const a = api();
    const run = chain.then(async () => {
      if (api() !== a) return;
      const w = want();
      if (w === shown) return;
      const r = await inner(shown, w);
      if (r === 'superseded') { shown = SHOWN_UNKNOWN; log(`[sky] clouds →${w} superseded by →${want()} mid-bake; the next swap takes over`); }
      else if (r) shown = w;
    });
    chain = run.catch(() => {});
    return run;
  }
  return { swap, reset: () => { shown = null; }, shown: () => shown };
}
