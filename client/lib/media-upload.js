import { CONFIG } from './base.js';

/** The browser's file picker for `accept`: the file, or null when it is closed without one. */
export function pickFile(accept) {
  return new Promise((resolve) => {
    const inp = Object.assign(document.createElement('input'), { type: 'file', accept });
    inp.onchange = () => resolve(inp.files?.[0] ?? null); inp.oncancel = () => resolve(null);
    inp.click();
  });
}
/** Sends `file` through the store door as `as`: the door's answer, its path checked to be under `store`. */
export async function uploadAs(as, file, store) {
  const r = await fetch(`/upload?${new URLSearchParams({ as, name: file.name })}`, { method: 'POST', body: file, headers: CONFIG.token ? { authorization: `Bearer ${CONFIG.token}` } : {} });
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  const answer = await r.json();
  if (typeof answer.path !== 'string' || !answer.path.startsWith(store)) throw new Error(`upload answered with an unexpected path: ${answer.path}`);
  return answer;
}
