// test/client/client-boot-pure-test.ts — pure client boot/shader/CSP unit checks consolidated from shader-emit,
// lite-graph, backend-choice, and csp.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/client-boot-pure-test.ts
// @ts-nocheck
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import * as TSL from "../../client/node_modules/three/build/three.tsl.js";
import * as THREE from "../../client/node_modules/three/build/three.webgpu.js";
import { compileShader, SHADER_FUNCTIONS, SHADER_INPUTS, SHADER_OUTPUTS } from "../../shared/shaderlang.js";
import { emitShader, shaderFunctions, shaderInputs } from "../../client/lib/render/shader-emit.js";
import { decideBackend } from "../../client/lib/render/backend_choice.js";
import { inlineScriptHashes } from "../../server/csp.ts";
import { suite } from "../gate/suite.ts";

const { check, done } = suite("client-boot-pure");

// ---- 1. shader-emit (client/lib/render/shader-emit.js) ----
{
  const time = TSL.uniform(0);
  const emit = (src: string) => { const g = compileShader(src); if (!g.ok) throw new Error(`${g.error.line}:${g.error.col} ${g.error.message}`); return { g, r: emitShader({ TSL, THREE }, g, time) }; };

  console.log("\none vocabulary:");
  {
    const fns = shaderFunctions(TSL), ins = shaderInputs(TSL, time);
    check("E1 every function the language knows has an emitter, and the emitter has no others", JSON.stringify(Object.keys(SHADER_FUNCTIONS).sort()) === JSON.stringify(Object.keys(fns).sort()),
      `language only: ${Object.keys(SHADER_FUNCTIONS).filter((n) => !(fns as any)[n])}; emitter only: ${Object.keys(fns).filter((n) => !(SHADER_FUNCTIONS as any)[n])}`);
    check("E2 every input has an emitter that answers a node", Object.keys(SHADER_INPUTS).every((n) => (ins as any)[n]?.()?.isNode), Object.keys(SHADER_INPUTS).filter((n) => !(ins as any)[n]?.()?.isNode).join(", "));
    const bare = shaderInputs(TSL, time, () => false, THREE);
    check("E2b a mesh with no uv or vertex colour reads them from a uniform holding what absence means (0, 0 and white), never a constant", (bare as any).uv().isUniformNode && (bare as any).uv().value.x === 0 && (bare as any).vertexColor().isUniformNode && (bare as any).vertexColor().value.toArray().join() === "1,1,1,1" && !(ins as any).uv().isUniformNode);
  }

  console.log("\nevery function builds, in every form it takes:");
  {
    const VALS: Record<string, string> = { float: "uv.x", vec2: "uv", vec3: "position", vec4: "vertexColor" };
    const T = ["float", "vec2", "vec3", "vec4"]; let built = 0; const broke: string[] = [];
    const combos = (n: number): string[][] => (n === 0 ? [[]] : combos(n - 1).flatMap((c) => T.map((t) => [...c, t])));
    for (const [name, resolve] of Object.entries(SHADER_FUNCTIONS)) for (let n = 0; n <= 4; n++) for (const types of combos(n)) {
      const r = (resolve as any)(types); if (!r) continue;
      const args = types.map((t, i) => (r.constArgs?.includes(i) ? "3" : VALS[t]));
      const out = r.ret === "float" ? `roughness = ${name}(${args.join(", ")});` : `color = vec3(${name}(${args.join(", ")})${r.ret === "vec2" ? ", 0.0" : r.ret === "vec4" ? ".xyz" : ""});`;
      try { const { r: e } = emit(out); if (!Object.values(e.outputs).every((x: any) => x?.isNode)) broke.push(out); built++; } catch (x) { broke.push(`${out} → ${(x as Error).message}`); }
    }
    check(`E3 ${built} calls (every function, every argument form) build a node`, built > 150 && broke.length === 0, broke.slice(0, 5).join(" | "));
  }

  console.log("\nevery kind of node builds:");
  {
    const { g, r } = emit(`uniform float speed; uniform vec2 a2; uniform vec3 tint; uniform vec4 a4;
      int k = int(uv.x * 4.0) % 3; bool b = uv.x > 0.5 && !(uv.y < 0.1) || k == 1 || k != 2 || uv.x <= 0.2 || uv.y >= 0.3;
      vec3 c = b ? tint * speed : -position; c.rg = c.gr % 2.0; c /= 2.0; c -= vec3(a2, 0.0) + a4.xyz;
      color = c; emissive = baseEmissive + baseColor * instance; roughness = baseRoughness - float(k); metalness = baseMetalness; opacity = baseOpacity * 0.5;
      normal = normalWorld + normalView + viewDir + positionWorld + normal; position += normal * sin(time) + vec3(vertexColor.a);
      if (uv.x > 0.9) discard;`);
    const ops = new Set(g.nodes.map((n: any) => n.op));
    check("E4 a program using every kind of node (const, input, uniform, un, bin, ctor, swz, select) builds every output and the discard", ["const", "input", "uniform", "un", "bin", "ctor", "swz", "select"].every((o) => ops.has(o))
      && JSON.stringify(Object.keys(r.outputs).sort()) === JSON.stringify(Object.keys(SHADER_OUTPUTS).sort()) && Object.values(r.outputs).every((x: any) => x.isNode) && r.discard?.isNode === true, [...ops].join(","));
    check("E5 one uniform node per name, holding a value of its type", r.uniforms.size === 4 && r.uniforms.get("speed")!.node.value === 0 && r.uniforms.get("a2")!.node.value.isVector2 && r.uniforms.get("tint")!.node.value.isVector3 && r.uniforms.get("a4")!.node.value.isVector4);
    const { r: twice } = emit("uniform float s; float a = sin(uv.x * s); roughness = a; metalness = a;");
    check("E6 work two outputs share is one node, built once", twice.outputs.roughness === twice.outputs.metalness && twice.uniforms.size === 1);
    check("E7 `time` is the caller's node (one clock for every shader)", emit("roughness = time;").r.outputs.roughness === time);
  }
}

// ---- 2. lite-graph (client/lite.js static & dynamic import graph) ----
{
  const ROOT = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
  const entry = path.join(ROOT, "client/lite.js");
  const RE = /(?:^|\n)\s*(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  const DYN = /\bimport\s*\(\s*(?:(['"])([^'"\n]*)\1\s*\)|([^)\n]*))/g;
  const stripComments = (s) => {
    let out = "", prev = "";
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === "/" && s[i + 1] === "/") { while (i < s.length && s[i] !== "\n") i++; out += "\n"; continue; }
      if (c === "/" && s[i + 1] === "*") { const e = s.indexOf("*/", i + 2); i = e < 0 ? s.length : e + 1; out += " "; continue; }
      const regex = c === "/" && (prev === "" || "(,=:[!&|?{};+-*%<>~^".includes(prev) || /\b(return|typeof|case|in|of|void)$/.test(out));
      if (c === "'" || c === '"' || c === "`" || regex) {
        let j = i + 1, cls = false;
        for (; j < s.length; j++) {
          if (s[j] === "\\") { j++; continue; }
          if (regex && s[j] === "[") cls = true; else if (regex && s[j] === "]") cls = false;
          else if (s[j] === c && !cls) break;
          else if (c !== "`" && s[j] === "\n") break;
        }
        out += s.slice(i, j + 1); i = j; prev = c; continue;
      }
      out += c;
      if (!/\s/.test(c)) prev = c;
    }
    return out;
  };
  const PACKAGE = /^(@[\w.-]+\/)?[\w.-]+(\/[\w.\/-]*)?$/;
  const parent = new Map([[entry, null]]), bare = [], computed = [], unwalked = [];
  const q = [entry];
  while (q.length) {
    const f = q.shift();
    const src = stripComments(fs.readFileSync(f, "utf8"));
    const dyn = [];
    for (const m of src.matchAll(DYN)) if (m[1]) dyn.push(m[2]); else computed.push(`import(${m[3]}) in ${path.relative(ROOT, f)}`);
    for (const sp of [...[...src.matchAll(RE)].map((m) => m[1]), ...dyn]) {
      if (!sp.startsWith("./") && !sp.startsWith("../")) {
        (PACKAGE.test(sp) ? bare : unwalked).push(`${sp} (from ${path.relative(ROOT, f)})`);
        continue;
      }
      const r = path.resolve(path.dirname(f), sp);
      if (!parent.has(r)) { parent.set(r, f); q.push(r); }
    }
  }
  const chain = (f) => { const c = []; for (let x = f; x; x = parent.get(x)) c.unshift(path.relative(ROOT, x)); return c.join(" -> "); };
  check("the walk found the graph (lite.js reaches net.js)", parent.has(path.join(ROOT, "client/lib/net.js")), `${parent.size} files`);
  for (const bad of ["client/lib/core.js", "client/lib/world.js"]) {
    const f = path.join(ROOT, bad);
    check(`lite never imports ${bad}`, !parent.has(f), parent.has(f) ? chain(f) : "");
  }
  check("Every import() in the lite graph names a literal path that the walk can follow.", computed.length === 0, computed.join(", "));
  check("Every import path in the lite graph starts with ./ or ../, or is a bare package name, because the walk cannot follow an absolute path or a URL.", unwalked.length === 0, unwalked.join(", "));
  const engine = bare.filter((b) => /^three(\/|\s|$)|three-vrm|three-mesh-bvh/.test(b));
  check("lite imports no three / three-vrm module", engine.length === 0, engine.join(", "));
  const html = fs.readFileSync(path.join(ROOT, "client/index.html"), "utf8");
  const ret = html.indexOf("if (lite) return;"), pre = html.indexOf("l.rel = 'modulepreload'");
  check("index.html returns for lite before it preloads a single engine module", ret > 0 && pre > ret, `return at ${ret}, preload at ${pre}`);
}

// ---- 3. backend-choice (client/lib/render/backend_choice.js) ----
console.log("\nBACKEND CHOICE");
{
  const d = (q, o = {}) => decideBackend({ params: new URLSearchParams(q), backendPref: null, headsetSeen: false, webgpuXR: false, ...o });
  check("?xr=1 is an XR boot", d("xr=1").xrBoot === true);
  check("?xr=0 is NOT an XR boot", d("xr=0").xrBoot === false);
  check("bare ?xr is NOT an XR boot", d("xr").xrBoot === false);
  check("no ?xr is not an XR boot", d("").xrBoot === false);
  check("XR boot without WebGPU-XR forces WebGL", d("xr=1").forceWebGL === true);
  check("XR boot with WebGPU-XR flags stays on WebGPU", d("xr=1", { webgpuXR: true }).forceWebGL === false && d("xr=1", { webgpuXR: true }).xrOnWebGPU === true);
  check("?xr=0 on a WebGPU desktop does not force WebGL", d("xr=0", { webgpuXR: false }).forceWebGL === false);
  check("tolerant render list installs at boot only for an XR boot", d("xr=1").installTolerance === true && d("xr=0").installTolerance === false && d("").installTolerance === false);
  check("?webgl=1 forces WebGL", d("webgl=1").forceWebGL === true && d("webgl=1").backendPref === "webgl");
  check("?webgpu=1 wins over a persisted webgl preference", d("webgpu=1", { backendPref: "webgl" }).backendPref === "webgpu");
  check("persisted webgl preference forces WebGL", d("", { backendPref: "webgl" }).forceWebGL === true);
  check("auto + headset seen + no WebGPU-XR flags → WebGL (VR enters without a reload)", d("", { headsetSeen: true }).forceWebGL === true);
  check("auto + headset seen + WebGPU-XR flags → WebGPU", d("", { headsetSeen: true, webgpuXR: true }).forceWebGL === false);
  check("auto + no headset → WebGPU", d("").forceWebGL === false);
  check("explicit webgpu + headset seen + no flags stays on WebGPU (the panel warns; no silent override)", d("", { backendPref: "webgpu", headsetSeen: true }).forceWebGL === false);
  check("explicit webgpu + XR boot + no flags forces WebGL (XR cannot ride WebGPU here)", d("xr=1", { backendPref: "webgpu" }).forceWebGL === true);
  check("tolerant render list does NOT install for a headset-seen desktop boot", d("", { headsetSeen: true }).installTolerance === false && d("", { headsetSeen: true, webgpuXR: true }).installTolerance === false);
  check("explicit webgl + XR boot with flags still forces WebGL", d("xr=1&webgl=1", { webgpuXR: true }).forceWebGL === true && d("xr=1&webgl=1", { webgpuXR: true }).xrOnWebGPU === false);
}

// ---- 4. csp (server/csp.ts inlineScriptHashes) ----
{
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
}

done();
