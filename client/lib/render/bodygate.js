let release = null;
let released = false;
let armed = false;
export function armBodyGate() { armed = true; }
export const bodyGateArmed = () => armed;
const gate = new Promise((res) => { release = res; });
export function bodyGate() { return gate; }
export function releaseBodyGate(why = 'body') {
  if (released) return;
  released = true;
  try { console.log(`[body] gate open: ${why}`); } catch { }
  release?.();
}
export const bodyGateOpen = () => released;
export function awaitBodyGate(maxMs = 12000) {
  if (!armed || released) return Promise.resolve(released ? 'open' : 'unarmed');
  let timer;
  return Promise.race([gate.then(() => 'open'), new Promise((r) => { timer = setTimeout(() => r('timeout'), maxMs); })])
    .finally(() => clearTimeout(timer));
}
