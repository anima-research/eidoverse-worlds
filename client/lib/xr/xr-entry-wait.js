// Asking the browser for a VR session when it may never answer: a stuck SteamVR or browser neither grants nor refuses.
// A request can't be taken back, and while one is out the browser refuses another, so "again" is waiting on the same one.
export const ANSWER_MS = 15000;

/** @param deps {{ request(init) → Promise<XRSession>, stillWaiting() → Promise<boolean> (keep waiting? asked every
 *  ANSWER_MS without an answer), stopAsking() (the browser answered first: take that question down), unwanted(session) (it
 *  came after the person carried on without it), setTimer, clearTimer }}
 *  @returns ask(init) → the session, or null when the person carried on without it; a refusal throws as the browser's own */
export function makeSessionAsk({ request, stillWaiting, stopAsking, unwanted, setTimer, clearTimer }) {
  let out = null, wanted = false;   // the request the browser hasn't answered, as {session} | {error}
  return async function ask(init) {
    wanted = true;
    const mine = out ??= request(init).then((session) => ({ session }), (error) => ({ error })).then((a) => {
      out = null;
      if (!wanted && a.session) unwanted(a.session);
      return a;
    });
    for (;;) {
      let timer;
      const late = new Promise((r) => { timer = setTimer(() => r(null), ANSWER_MS); });
      let a = await Promise.race([mine, late]);
      clearTimer(timer);
      if (!a) {
        a = await Promise.race([mine, stillWaiting().then((yes) => { wanted = yes; return yes ? null : {}; })]);
        if (!a) continue;
        if (a.session || a.error) stopAsking();
      }
      if (a.error) throw a.error;
      return a.session ?? null;
    }
  };
}
