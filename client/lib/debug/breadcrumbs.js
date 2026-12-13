// Same-origin tabs share the browser renderer and a dying renderer can drop localStorage writes, so crash breadcrumbs stream over the live socket.

import { net } from '../net.js';

let _bcN = 0;
export const BC = new URLSearchParams(location.search).has('bc')
  ? (tag) => {
    try { net.ws?.readyState === 1 && net.ws.send(JSON.stringify({ type: 'bc', tag: `${++_bcN} ${tag}` })); } catch { }
  }
  : () => {};
globalThis.__ewBC = BC;
