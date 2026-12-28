/** Text for HTML, in an element or a quoted attribute. */
export const esc = (s = "") => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const STYLE = `:root{--bg:#16181c;--fg:#e4e4e2;--dim:#9a9c9f;--link:#9cc3ff;--line:#4a4e56;--card:#1d2025;--bad:#ffb4a8}@media (prefers-color-scheme:light){:root{--bg:#f6f5f2;--fg:#1d1e20;--dim:#5d5f63;--link:#1d5fbf;--line:#a9a7a1;--card:#fff;--bad:#a02313}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}main{max-width:640px;margin:0 auto;padding:24px 16px 64px;overflow-wrap:anywhere}
h1{font-size:24px;line-height:1.25;margin:0 0 8px}h2{font-size:17px;margin:28px 0 6px}p{margin:0 0 8px;white-space:pre-line}ul{margin:0;padding-left:20px}li{margin:4px 0}a{color:var(--link)}.dim{color:var(--dim);font-size:14px}.bad{color:var(--bad);font-weight:600}
label,legend{display:block;font-weight:600;margin:12px 0 4px;padding:0}fieldset{border:0;margin:0;padding:0}fieldset label{display:flex;gap:8px;align-items:baseline;font-weight:400;margin:0;padding:4px 0}.two{display:grid;grid-template-columns:1fr 1fr;gap:12px;align-items:end}
input[type=text],textarea{display:block;width:100%;padding:9px;font:inherit;color:inherit;background:var(--card);border:1px solid var(--line);border-radius:6px}button{margin:14px 0 8px;padding:10px 24px;font:inherit;font-weight:600;color:var(--bg);background:var(--fg);border:0;border-radius:6px;cursor:pointer}.number{font:600 28px/1.4 ui-monospace,Consolas,monospace}`;
/** A plain page of the server's own, with no script. `title` is text; `body` is HTML, so what somebody typed goes through `esc` first. */
export const page = (title: string, body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><style>${STYLE}</style></head><body><main><h1>${esc(title)}</h1>
${body}</main></body></html>`, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "same-origin", ...headers } });
