// test/client/wiring-check.ts — "this product file still says X / no longer says Y", one table: every row carries its controls.
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/client/wiring-check.ts
// A row passes on the real text, and each control (strip a `must` match, inject a `not` sample, add one more `count` match,
// move `before`'s first after its second) must turn it red, so a drifted anchor fails instead of passing vacuously
// (the door-media-whitelist idiom). A row with a `not` needs a positive sibling: an absent subject is not clean.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { suite } from "../gate/suite.ts";

const ROOT = join(import.meta.dir, "..", "..");
const read = (f: string) => readFileSync(join(ROOT, f), "utf8");
const walkJs = (d: string): string[] => readdirSync(join(ROOT, d)).flatMap((f) => { const p = `${d}/${f}`; return statSync(join(ROOT, p)).isDirectory() ? walkJs(p) : p.endsWith(".js") ? [p] : []; });
const S = suite("wiring");
const check = (name: string, ok: unknown, detail?: unknown) => S.check(name, ok, detail);

type Row = { name: string; file: string; scope?: (s: string) => string; must?: RegExp[]; not?: [RegExp, string][]; count?: [RegExp, number]; before?: [string, string] };
const fnBody = (sig: string) => (s: string) => { const a = s.indexOf(sig); return a < 0 ? "" : s.slice(a, s.indexOf("\n}", a) + 2); };
const after = (anchor: string, len: number) => (s: string) => { const a = s.indexOf(anchor); return a < 0 ? "" : s.slice(a, a + len); };
const between = (a: string, b: string) => (s: string) => { const i = s.indexOf(a), j = s.indexOf(b, i); return i < 0 || j < 0 ? "" : s.slice(i, j); };
const IMG = /<img\b(?:"[^"]*"|'[^']*'|\$\{[^}]*\}|\$(?!\{)|[^>"'$])*>/g;
const orreryImgs = (s: string) => (s.match(IMG) ?? []).filter((t) => /ORRERY\)?\}\/api\/assets\//.test(t)).map((t) => t.replace(/\s+/g, " ")).join("\n");

const ROWS: Row[] = [
  // headset-seen: the copy claims only what is known, and the stamp is a time
  { name: "core.js migrates the headset marker on read and writes the stamp back", file: "client/lib/core.js", must: [/migrateHeadsetSeen/, /setItem\(PREF_HEADSET_SEEN, migrated\)/] },
  { name: "the boot backend choice asks the headset predicate", file: "client/lib/core.js", must: [/headsetSeen: headsetSeenRecently\(\)/] },
  { name: "the Video panel says a headset has been USED here, never that one IS present", file: "client/lib/ui/videopanel.js", must: [/has been used here/i],
    not: [[/headset is present/i, "a headset is present"], [/Right now: a headset/i, "Right now: a headset"]] },
  { name: "the no-headset branch is past-tense too", file: "client/lib/ui/videopanel.js", must: [/No headset has been used here recently/i], not: [[/no headset sensed/i, "no headset sensed"]] },
  { name: "the WebGPU warning is past-tense", file: "client/lib/ui/videopanel.js", must: [/A headset has been used here/], not: [[/⚠ A headset is present/, "⚠ A headset is present"]] },
  { name: "the panel asks the predicate, not the raw bit", file: "client/lib/ui/videopanel.js", must: [/headsetSeenRecently\(\)/], not: [[/PREF_HEADSET_SEEN\) === '1'/, "getItem(PREF_HEADSET_SEEN) === '1'"]] },
  { name: "a granted session stamps the TIME at exactly two writers, never a flag", file: "client/lib/xr/xr.js", count: [/setItem\(PREF_HEADSET_SEEN, String\(Date\.now\(\)\)\)/g, 2],
    not: [[/setItem\(PREF_HEADSET_SEEN, '1'\)/, "setItem(PREF_HEADSET_SEEN, '1')"], [/setItem\('ew-headset-seen', '1'\)/, "setItem('ew-headset-seen', '1')"]] },
  // the ring's repaint on a mic change is xrringpaint.js's (xr-ring-repaint-test runs it): xr.js hands it the open ring and keeps no subscription of its own
  { name: "xr.js follows the mic glyph through xrringpaint.js, with the ring only while it is open", file: "client/lib/xr/xr.js",
    must: [/import\s*\{[^}]*\bfollowMicIndicator\b[^}]*\}\s*from\s*'\.\/xrringpaint\.js'/, /^followMicIndicator\(bus, \(\) => \(radialOpen \? radial : null\), ringIconTexture\);/m,
      /^function repaintRing\(\) \{ repaintSlots\(radial, ringIconTexture\); \}/m],
    not: [[/bus\.on\(\s*['"`]mic:indicator/, "bus.on('mic:indicator', () => repaintRing())"]] },
  // an SVG is drawn through svgimage.js, which keeps each loaded Image: one drawn before is on the canvas in the turn it is asked for
  { name: "the ring's slots draw their SVG through svgimage.js, and xr.js makes no Image of its own", file: "client/lib/xr/xr.js",
    must: [/import\s*\{\s*svgImage\s*\}\s*from\s*'\.\/svgimage\.js'/, /^    svgImage\(svg, \(img\) => \{ g\.save\(\); g\.setTransform\(1, 0, 0, 1, 64, 64\); g\.drawImage\(img, -30, -30, 60, 60\); g\.restore\(\); tex\.needsUpdate = true; \}\);/m],
    not: [[/new Image\(/, "const img = new Image();"]] },
  { name: "the VR mic icon draws its glyph through svgimage.js, keeping its stale-paint guard", file: "client/lib/xr/xrmicicon.js",
    must: [/import\s*\{\s*svgImage\s*\}\s*from\s*'\.\/svgimage\.js'/, /^  svgImage\(svg\(84\), \(img\) => \{ if \(mine !== painted\) return; g\.drawImage\(img, 22, 22, 84, 84\); tex\.needsUpdate = true; \}\);/m],
    not: [[/new Image\(/, "const img = new Image();"]] },
  // locomotion-clip: an extracted policy someone calls
  { name: "controller.js imports selectClip from the real policy module and calls it", file: "client/lib/player/controller.js",
    must: [/import\s*\{[^}]*\bselectClip\b[^}]*\}\s*from\s*'\.\.\/avatar\/locomotion_clip\.js'/, /\bselectClip\s*\(/, /setClip\([^)]*\.opts\s*\)/] },
  { name: "controller.js hands selectClip the body's size", file: "client/lib/player/controller.js", must: [/selectClip\(\{[^}]*\bscale:\s*me\.userScale/] },
  // scoped to the locomotion setClip call (the one with options): the flight path's me.setClip(clip, speed) takes none
  { name: "the tick hands setClip the selected opts, no fade re-derived at the call site", file: "client/lib/player/controller.js",
    scope: (s) => s.split("\n").find((l) => /me\.setClip\([^)]*,[^)]*,/.test(l)) ?? "", must: [/\.opts\s*\)/], not: [[/fade:/, "fade: 0.2"]] },
  // finger-curl: the filter's shape (its executed model and constants stay in finger-curl-test)
  { name: "sampleFingerCurl consults elapsed time, a speed-driven cutoff and a dt clamp", file: "client/lib/xr/xr-fingercurl.js", scope: fnBody("function sampleFingerCurl()"),
    must: [/performance\.now\(\)/, /oneEuroAlpha\(/, /CURL_MIN_CUTOFF \+ CURL_BETA \* Math\.abs\(st\.dx\)/, /Math\.min\(0\.1,/] },
  { name: "no hard jump/threshold branch survives in the filter", file: "client/lib/xr/xr-fingercurl.js", scope: fnBody("function sampleFingerCurl()"),
    must: [/oneEuroAlpha\(/], not: [[/\? raw :/, "const v = big ? raw : st.x;"], [/CURL_JUMP/, "if (d > CURL_JUMP) st.x = raw;"]] },
  // bodies-wear: the restored wear button is not a no-op
  { name: "switchAvatar's same-path early return exempts the capsule", file: "client/lib/player/mybody.js", must: [/if \(path === myAvatarPath && !me\?\.isCapsule\) return;/] },
  // conjure-coop: under COOP the poll owns login completion, one idempotent teardown
  { name: "login: one shared cleanup latches done, removes the listener, clears the timer", file: "client/lib/edit/generate.js", scope: between("let done = false", "} catch (e) { report('orrery login'"),
    must: [/const cleanup = \(\) => \{[^}]*done = true;[\s\S]*?removeEventListener\('message', onMsg\);[\s\S]*?clearInterval\(poll\);/] },
  { name: "login: the timeout runs the teardown (abandon), not a bare clearInterval", file: "client/lib/edit/generate.js", scope: between("let done = false", "} catch (e) { report('orrery login'"),
    must: [/tries > 45\) \{ abandon\(/], not: [[/tries > 45\) \{ clearInterval/, "if (++tries > 45) { clearInterval(poll); return; }"]] },
  { name: "login: abandon restores a retryable state, and messages are checked against the Orrery's origin", file: "client/lib/edit/generate.js", scope: between("let done = false", "} catch (e) { report('orrery login'"),
    must: [/const abandon[\s\S]*?connected = false/, /ev\.origin !== new URL\(ORRERY\)\.origin/] },
  { name: "every Orrery asset <img> sends credentials (without, a cross-origin thumbnail 401s and the picker is blank)", file: "client/lib/edit/generate.js", scope: orreryImgs,
    must: [/^<img crossorigin="use-credentials" src="\$\{esc\(ORRERY\)\}\/api\/assets\//m],
    not: [[/^(?!.*crossorigin="use-credentials").*ORRERY\)?\}\/api\/assets\//m, '<img src="${ORRERY}/api/assets/${id}/file" alt="">'],
      [/^(?!.*crossorigin="use-credentials").*ORRERY\)?\}\/api\/assets\//m, '<img title="a > b" src="${esc(ORRERY)}/api/assets/${esc(id)}/file">']] },
  // channel-cap-gate: typing and streaming are notifications, gated before their relays start, handled in one place
  { name: "channels/typing is gated on channelsTyping before the relay starts", file: "mcpl/net-server.ts", scope: after("private onTyping(", 1400), before: ["capAllowed(CAP.channelsTyping)", "this.typing.start("] },
  { name: "channels/outgoing/chunk is gated on channelsStreaming before StreamRelay starts", file: "mcpl/net-server.ts", scope: after("private onOutgoingChunk(", 1000), before: ["capAllowed(CAP.channelsStreaming)", "this.stream.chunk("] },
  { name: "channels/outgoing/complete is gated on channelsStreaming before StreamRelay closes", file: "mcpl/net-server.ts", scope: after("private onOutgoingComplete(", 1000), before: ["capAllowed(CAP.channelsStreaming)", "this.stream.complete("] },
  { name: "tools/input/chunk is gated on toolInputStreaming before StreamRelay starts", file: "mcpl/net-server.ts", scope: after("private onToolInputChunk(", 1000), before: ["capAllowed(CAP.toolInputStreaming)", "this.stream.toolChunk("] },
  { name: "tools/input/abort is gated on toolInputStreaming before StreamRelay aborts", file: "mcpl/net-server.ts", scope: after("private onToolInputAbort(", 1000), before: ["capAllowed(CAP.toolInputStreaming)", "this.stream.toolAbort("] },
  { name: "the typing and stream notifications are each handled once, in the notification listener", file: "mcpl/net-server.ts", count: [/method\.CHANNELS_TYPING/g, 1],
    must: [/this\.conn\.on\("notification"[\s\S]{0,400}method\.CHANNELS_TYPING[\s\S]{0,200}this\.onTyping\(/, /this\.conn\.on\("notification"[\s\S]{0,600}"tools\/input\/chunk"[\s\S]{0,200}this\.onToolInputChunk\(/, /this\.conn\.on\("notification"[\s\S]{0,1000}method\.CHANNELS_OUTGOING_CHUNK[\s\S]{0,200}this\.onOutgoingChunk\(/] },
  { name: "this.onTyping( is called from exactly one place", file: "mcpl/net-server.ts", count: [/this\.onTyping\(/g, 1] },
  { name: "the session gives its first body a say hook that stops the typing relay", file: "mcpl/net-server.ts", scope: after("this.channelId = `world:${this.agent.world}`;", 300), must: [/this\.agent\.onSaid = \(\) => this\.typing\.stop\(\);/] },
  { name: "wireAgentCallbacks gives a body the say hook that stops the typing relay", file: "mcpl/net-server.ts", scope: after("private wireAgentCallbacks(", 500), must: [/agent\.onSaid = \(\) => this\.typing\.stop\(\);/] },
  { name: "travel wires the next body's callbacks before taking the say hook from the old one", file: "mcpl/net-server.ts", scope: after("const next = this.createAgent(w);", 1600), before: ["this.wireAgentCallbacks(next);", "old.onSaid = null;"] },
];
// a client writer of an `until` uses serverUntil, never the raw fractional clock
const CLIENT = walkJs("client/lib");
ROWS.push({ name: "no client file writes until: serverNow() + …; serverUntil is what they use", file: CLIENT.join(" "), must: [/serverUntil\(/], not: [[/until:\s*serverNow\(\)\s*\+/, "{ until: serverNow() + ms }"]] });

const textOf = (r: Row) => { const t = r.file.split(" ").map(read).join("\n"); return r.scope ? r.scope(t) : t; };
const holds = (r: Row, s: string) => s.length > 0 && (r.must ?? []).every((m) => new RegExp(m.source, m.flags.replace("g", "")).test(s))
  && (r.not ?? []).every(([n]) => !new RegExp(n.source, n.flags.replace("g", "")).test(s))
  && (!r.count || (s.match(r.count[0]) ?? []).length === r.count[1])
  && (!r.before || (s.indexOf(r.before[0]) >= 0 && s.indexOf(r.before[1]) > s.indexOf(r.before[0])));
for (const r of ROWS) {
  const s = textOf(r);
  check(r.name, holds(r, s), s ? "" : "its scope anchor is gone");
  check(`  (a positive anchor beside every negative one)`, !r.not || !!(r.must?.length || r.count || r.before));
  const controls: [string, string][] = [
    ...(r.must ?? []).map((m): [string, string] => [`strip ${m.source.slice(0, 40)}`, s.replace(new RegExp(m.source, m.flags.includes("g") ? m.flags : m.flags + "g"), "")]),
    ...(r.not ?? []).map(([, bad]): [string, string] => [`inject "${bad}"`, `${s}\n${bad}`]),
    ...(r.count ? [[`one more ${r.count[0].source.slice(0, 40)}`, `${s}\n${s.match(r.count[0])?.[0] ?? ""}`] as [string, string]] : []),
    ...(r.before ? [[`${r.before[0]} after ${r.before[1]}`, s.replace(r.before[0], "") + r.before[0]] as [string, string]] : []),
  ];
  for (const [what, corrupt] of controls) check(`  control: ${what} → red`, !holds(r, corrupt));
}

// the MCPL dispatch, every method in it: a tools/* method consults toolsAllowed(), a channels/* method its capability,
// and an ungated one says why; a new case with no row here is red (widened from tools/list, tools/call and three channels)
{
  const src = read("mcpl/net-server.ts");
  const sw = between("switch (req.method) {", "default:")(src);
  const UNGATED: Record<string, string> = {
    '"mcpl/manifest"': "§17.4: the host fetches the manifest itself",
    "method.FEATURE_SETS_UPDATE": "the host's policy is what opens the gates",
    "method.CHANNELS_LIST": "lists the channels; publishing and opening are gated",
  };
  const CHANNEL_CAP: Record<string, string> = { CHANNELS_PUBLISH: "channelsPublish", CHANNELS_OPEN: "channelsLifecycle", CHANNELS_CLOSE: "channelsLifecycle" };
  const cases = [...sw.matchAll(/^\s*case (.+?):/gm)].map((m, i, all) => ({ label: m[1], body: sw.slice(m.index!, all[i + 1]?.index ?? sw.length) }));
  check("the dispatch is found, tools/list, tools/call and the channels cases in it", cases.length >= 6 && ["\"tools/list\"", "\"tools/call\"", "method.CHANNELS_PUBLISH"].every((l) => cases.some((c) => c.label === l)), cases.map((c) => c.label).join(" "));
  for (const { label, body } of cases) {
    const tool = /^"tools\//.test(label), chan = /^method\.(CHANNELS_\w+)$/.exec(label)?.[1];
    if (UNGATED[label]) { check(`${label} is ungated on purpose: ${UNGATED[label]}`, !tool && !body.includes("capAllowed(") && !body.includes("toolsAllowed()")); continue; }
    if (tool) { check(`${label} consults toolsAllowed()`, body.includes("toolsAllowed()")); continue; }
    if (chan) { check(`${label} is gated on ${CHANNEL_CAP[chan] ?? "a capability (none declared here)"}`, !!CHANNEL_CAP[chan] && body.includes(`capAllowed(CAP.${CHANNEL_CAP[chan]})`)); continue; }
    check(`${label}: a dispatch case with no gate declared here`, false, "add its capability check, or an UNGATED row saying why");
  }
}

S.done();
