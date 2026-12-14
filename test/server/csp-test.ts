// test/server/csp-test.ts — server/csp.ts inlineScriptHashes (LF/CRLF/CR, data-src vs src, </script> parsing).
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/server/csp-test.ts
import fs from "node:fs";
import { createHash } from "node:crypto";
import { inlineScriptHashes } from "../../server/csp.ts";
import { suite } from "../gate/suite.ts";

const { check, done } = suite("csp");

const browserHash = (text: string) => `'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`;
const body = "\n  let a = 1;\n  window.x = a;\n";
check("CSP1 an LF page's inline script hashes as the browser hashes it", inlineScriptHashes(`<script>${body}</script>`)[0] === browserHash(body));
check("CSP2 the same page saved with CRLF hashes the same (the parser sees LF)",
  inlineScriptHashes(`<script>${body.replaceAll("\n", "\r\n")}</script>`)[0] === browserHash(body), inlineScriptHashes(`<script>${body.replaceAll("\n", "\r\n")}</script>`));
check("CSP3 a lone CR is a line break to the parser too", inlineScriptHashes(`<script>${body.replaceAll("\n", "\r")}</script>`)[0] === browserHash(body));
const page = fs.readFileSync(new URL("../../client/index.html", import.meta.url), "utf8");
const lf = inlineScriptHashes(page.replace(/\r\n?/g, "\n")), crlf = inlineScriptHashes(page.replace(/\r\n?/g, "\n").replaceAll("\n", "\r\n"));
check("CSP4 client/index.html gets the same policy whether it was checked out LF or CRLF", lf.length > 0 && lf.join() === crlf.join(), { lf: lf.length, crlf: crlf.length });
check("CSP5 a data-src attribute doesn't make an inline script external (it still runs, so it needs its hash)",
  inlineScriptHashes(`<script data-src="x">${body}</script>`)[0] === browserHash(body), inlineScriptHashes(`<script data-src="x">${body}</script>`));
check("CSP6 a real src attribute does (no hash for an external script)", inlineScriptHashes(`<script type="module" src="/main.js"></script>`).length === 0);
check("CSP7 \"</script foo>\" closes the script, as the parser closes it", inlineScriptHashes(`<script>${body}</script foo><script>window.y=2;</script>`).join() === [browserHash(body), browserHash("window.y=2;")].join(),
  inlineScriptHashes(`<script>${body}</script foo><script>window.y=2;</script>`));
check("CSP8 \"</script-z>\" and \"</scripts>\" don't close it (the parser keeps reading)", inlineScriptHashes(`<script>a</script-z>b</scripts>c</script>`)[0] === browserHash("a</script-z>b</scripts>c"),
  inlineScriptHashes(`<script>a</script-z>b</scripts>c</script>`));

done();
