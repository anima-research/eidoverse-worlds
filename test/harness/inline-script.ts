// client/index.html's inline scripts run before any module exists, so a test can't import them: it pulls one out of the
// served HTML (a copy would drift) and runs it against a stub page.
//
//   inlineScript(pattern)  the body of the first <script> in client/index.html that `pattern` matches, or null
//   runInPage(src, page)   runs `src` with `page` as its globalThis; each browser name on `page` (every key that is a plain
//                          identifier not starting with "__") is also passed in under its own name, so the script's bare
//                          `location` or `localStorage` reads the stub, not Bun's. The script's own state (`__ew…`) is
//                          read and written only through globalThis. URLSearchParams is Bun's unless `page` brings one.
//                          Returns `page`, so two scripts can run on one page in turn, as the browser runs them.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
let html: string | null = null;

export function inlineScript(pattern: RegExp): string | null {
  html ??= readFileSync(join(ROOT, "client/index.html"), "utf8");
  const m = html.match(pattern);
  return m ? m[0].replace(/^<script>/, "").replace(/<\/script>$/, "") : null;
}

export function runInPage<P extends Record<string, unknown>>(src: string, page: P): P & { globalThis: P } {
  const g = page as P & { globalThis: P };
  g.globalThis = page;
  const env: Record<string, unknown> = { URLSearchParams, ...page };
  const names = Object.keys(env).filter((k) => k !== "globalThis" && /^[A-Za-z_$][\w$]*$/.test(k) && !k.startsWith("__"));
  new Function("globalThis", ...names, src).apply(page, [page, ...names.map((k) => env[k])]);
  return g;
}
