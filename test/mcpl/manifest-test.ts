// test/mcpl/manifest-test.ts — MCPL manifest digest, token registry, door media whitelist, and author wire unit
// contracts consolidated from manifest, token-registry, door-media-whitelist, and author-wire.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/mcpl/manifest-test.ts
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalManifestJson, manifestRevision, ManifestDigestError, MANIFEST_WITH_REVISION } from "../../mcpl/manifest.ts";
import { lookupToken, readTokenRegistry, displayNameIndex, wireAuthors } from "../../mcpl/token-registry.ts";
import vectors from "../../mcpl/vectors/manifest-digest-vectors.json";
import { suite } from "../gate/suite.ts";

const S = suite("manifest", { quiet: true });
const check = (name: string, cond: unknown, detail?: unknown) => S.check(name, cond, detail);

// ---- 1. manifest (§17.2 digest conformance) ----
{
  for (const v of (vectors as any).vectors) {
    try {
      const canonical = canonicalManifestJson(v.input);
      if (v.expectError) { check(v.name, false, `expected ${v.expectError}, digested`); continue; }
      if (canonical !== v.canonicalJson) { check(v.name, false, `canonical mismatch`); continue; }
      const rev = manifestRevision(v.input);
      check(v.name, rev === v.digest, `digest mismatch: ${rev}`);
    } catch (e) {
      check(v.name, !!(v.expectError && e instanceof ManifestDigestError && e.code === v.expectError), `unexpected ${e instanceof ManifestDigestError ? e.code : e}`);
    }
  }
  const own = MANIFEST_WITH_REVISION;
  const rev1 = manifestRevision(own);
  const rev2 = manifestRevision({ ...own, revision: "sha256:WRONG" });
  check("own-manifest-revision-self-excluding", rev1 === rev2, `${rev1} !== ${rev2}`);
  check("own-manifest-carries-its-digest", own.revision === rev1, `${own.revision} !== ${rev1}`);
}

// ---- 2. token-registry (mcpl/token-registry.ts) ----
{
  const root = mkdtempSync(join(tmpdir(), "eido-token-registry-"));
  const live = join(root, "tokens.json");
  const example = join(root, "tokens.example.json");
  const messages: string[] = [];
  const log = { error: (m: unknown) => messages.push(String(m)), warn: (m: unknown) => messages.push(String(m)) };
  try {
    writeFileSync(example, JSON.stringify({ "public-example": { id: "example", name: "Example", world: "commons" } }));

    check("missing live registry authorizes nobody", Object.keys(readTokenRegistry(live, example, log)).length === 0);
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      const shut = join(root, "shut"); mkdirSync(shut); writeFileSync(join(shut, "tokens.json"), "{}"); chmodSync(shut, 0);
      const n = messages.length; readTokenRegistry(join(shut, "tokens.json"), example, log); chmodSync(shut, 0o700);
      const said = messages.slice(n).join("\n");
      check("an unsearchable directory is said as unreadable (EACCES), not missing", said.includes("unreadable") && said.includes("EACCES") && !said.includes("missing"), said);
    }
    writeFileSync(live, "{");
    check("malformed live registry authorizes nobody", Object.keys(readTokenRegistry(live, example, log)).length === 0);

    writeFileSync(live, JSON.stringify({
      "public-example": { id: "example", name: "Example", world: "commons" },
      "private-random": { id: "resident", name: "", world: "commons" },
      "malformed-private": { name: "No ID" },
      "": { id: "blank" },
    }));
    const accepted = readTokenRegistry(live, example, log);
    check("accepted registry has no prototype chain", Object.getPrototypeOf(accepted) === null);
    check("__proto__ cannot authenticate through prototype chain", lookupToken(accepted, "__proto__") === undefined);
    check("constructor cannot authenticate through prototype chain", lookupToken(accepted, "constructor") === undefined);
    check("toString cannot authenticate through prototype chain", lookupToken(accepted, "toString") === undefined);
    check("tracked example credential is rejected", !accepted["public-example"]);
    check("private credential remains accepted", accepted["private-random"]?.id === "resident");
    check("empty name falls back to id", accepted["private-random"]?.name === "resident");
    check("malformed private credential is ignored", !accepted["malformed-private"]);
    check("an empty key is no credential (a request with no token would match it)", !Object.hasOwn(accepted, ""));
    check("example rejection is logged", messages.some((m) => m.includes("public example credential")));

    rmSync(example);
    check("missing example registry fails closed", Object.keys(readTokenRegistry(live, example, log)).length === 0);
    writeFileSync(example, "{");
    check("malformed example registry fails closed", Object.keys(readTokenRegistry(live, example, log)).length === 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// ---- 3. door-media-whitelist (mcpl/agent.ts security boundary) ----
{
  const src = readFileSync(new URL("../../mcpl/agent.ts", import.meta.url), "utf8");
  const guard = src.slice(src.indexOf('const t = String(frame?.type ?? "")'),
                          src.indexOf("this.ws.send(JSON.stringify(frame));"));
  for (const allowed of ["sfu-answer", "sfu-ice", "sfu-want-negotiate", "sfu-pos", "voice-consent"]) {
    check(`outbound allows ${allowed}`, guard.includes(`"${allowed}"`));
  }
  const names = (block: string, frame: string) => block.includes(`"${frame}"`);
  for (const forbidden of ["request", "say", "spawn", "place", "remove", "kick", "ban",
                           "voice-moderate", "grant", "terrain", "attest"]) {
    check(`outbound REFUSES ${forbidden}`, !names(guard, forbidden));
  }
  check("outbound refusal is logged, not silent", /refusing to forward non-media frame/.test(guard));
  check("outbound refusal returns before the send", /refusing to forward non-media frame[^\n]*\n\s*return;/.test(guard));

  const inbound = src.slice(src.indexOf('case "relay-cred":'), src.indexOf('case "snapshot":'));
  const forwards = (block: string, frame: string) => block.includes(`case "${frame}":`);
  for (const fwd of ["relay-cred", "sfu-offer", "sfu-ice", "sfu-route",
                     "voice-consent", "surface-transition", "voice-service", "voice-moderated"]) {
    check(`inbound forwards ${fwd}`, forwards(inbound, fwd));
  }
  check("inbound hands the frames to the sidecar", /this\.onMedia\?\.\(msg\);\s*break;/.test(inbound));

  check("control: both extraction anchors were actually found",
    src.indexOf('const t = String(frame?.type ?? "")') >= 0 && src.indexOf('case "relay-cred":') >= 0
    && src.indexOf("this.ws.send(JSON.stringify(frame));") > src.indexOf('const t = String(frame?.type ?? "")')
    && src.indexOf('case "snapshot":') > src.indexOf('case "relay-cred":')
    && guard.length > 40 && inbound.length > 40);
  check('control: the forbidden-matcher detects "say" injected into the real guard',
    !names(guard, "say") && names(guard.replace('"sfu-answer"', '"sfu-answer" || t === "say"'), "say"));
  check("control: the inbound-matcher detects a case removed from the real block",
    forwards(inbound, "voice-service") && !forwards(inbound.replace(/case "voice-service":/g, ""), "voice-service"));
}

// ---- 4. author-wire (displayNameIndex & wireAuthors) ----
{
  const registry = {
    "secret-1": { id: "artie-kube", name: "Artie (kube)", world: "commons", avatar: "" },
    "secret-2": { id: "hesperus", name: "hesperus", world: "commons", avatar: "" },
    "secret-3": { id: "nameless", world: "commons", avatar: "" },
  };
  const index = displayNameIndex(registry as any);
  check("index maps an id to its distinct display name", index.get("artie-kube") === "Artie (kube)");
  check("index omits an id whose name equals the id", !index.has("hesperus"));
  check("index omits an id with no name", !index.has("nameless"));
  check("index is keyed by id, never by the secret", ![...index.keys()].some((k) => k.startsWith("secret-")));

  const wire = wireAuthors(index);
  const artie = wire.authorOf("artie-kube");
  check("author.name is the token display name", artie.name === "Artie (kube)");
  check("author.id is the addressing handle", artie.id === "artie-kube");
  check("an unnamed id falls back to itself", wire.authorOf("hesperus").name === "hesperus");
  check("an id the registry does not know renders as itself", wire.authorOf("stranger").name === "stranger");

  const line = wire.renderLine(artie, "over here");
  check("the rendered prefix is the id, not the display name", line === "⟨artie-kube⟩: «over here»");
  check("the display name never reaches the rendered text", !line.includes("Artie"));
  check("world lines render bare", wire.renderLine({ id: "world", name: "commons" }, "the sun sets") === "the sun sets");

  for (const names of [["First", "Second"], ["First", "shared"], ["shared", "First"], ["First", "Second", "First"]]) {
    const duplicates = Object.fromEntries(names.map((name, i) => [`key-${i}`, { id: "shared", name }]));
    check(`conflicting registry names fall back to id (${names.join(", ")})`, wireAuthors(displayNameIndex(duplicates as any)).authorOf("shared").name === "shared");
  }
  check("duplicate credentials with the same name remain unambiguous", displayNameIndex({
    a: { id: "shared", name: "Same" }, b: { id: "shared", name: "Same" },
  } as any).get("shared") === "Same");

  wire.rememberAuthor({ id: "visitor-anywhere", name: "Visitor (anywhere)" });
  check("admitted aid1 name is available without a registry entry", wire.authorOf("visitor-anywhere").name === "Visitor (anywhere)");
  wire.rememberAuthor({ id: "artie-kube", name: "Artie (admitted)" });
  check("the actual admitted credential takes precedence over registry names", wire.authorOf("artie-kube").name === "Artie (admitted)");
  wire.refreshIndex(new Map());
  check("failed reload preserves admitted legacy names", wire.authorOf("artie-kube").name === "Artie (admitted)");
  check("failed reload preserves admitted aid1 names", wire.authorOf("visitor-anywhere").name === "Visitor (anywhere)");
  wire.refreshIndex(new Map([["artie-kube", "Other credential"], ["offline", "Offline Resident"]]));
  check("registry reload cannot relabel an admitted identity", wire.authorOf("artie-kube").name === "Artie (admitted)");
  check("registry hints still name residents not yet admitted", wire.authorOf("offline").name === "Offline Resident");
  wire.rememberAuthor({ id: "artie-kube", name: "Artie (reconnected)" });
  check("a new admission updates the identity used for live and replayed authors", wire.authorOf("artie-kube").name === "Artie (reconnected)");
}

S.done();
