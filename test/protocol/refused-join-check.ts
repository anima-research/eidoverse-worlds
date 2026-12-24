// gate: lane=browser timeout=750
// test/protocol/refused-join-check.ts — a join the server refuses (close 4005) is SHOWN in the browser, in the server's words.
// The way it was lost: the inline boot script's early socket caught the refusal, and connect() threw that socket away
// (and with it the refusal) and dialled again, so the page showed an empty world and no message. Now connect() reads the
// buffered refusal for this page's join (net.js) and shows it; these rows hold that.
// One headless Chromium against a scratch sequencer (test/harness/harness.ts scratchBench) whose worlds dir holds:
//   old-x   a first-protocol log.jsonl (an old-format world: the server answers the operator with the "translate" visitor
//           sentence, a guest with world-unavailable, as nope: F23, Mica 11-05)
//   (nope)  nothing at all: world-unavailable, the same bytes a world this participant may not discover gets (§F F-3)
// The server always requires the hello, so every join below proves its client sends one:
//   W0 the page's early socket joins (one join, adopted); W0b ?earlysock=0's fresh connect (net.js) joins
// For each world, by both boot paths (the early socket, and ?earlysock=0's fresh connect), old-x as the operator:
//   W1 the refusal is on screen (an old world: the one-line splash; else the server's sentence), and still there 6 s later (not a 4-second toast)
//   W2 the bad-LINK wording ("is not a valid world name") is not shown — the name is fine
//   W3 the client knows it is refused (net.status 'rejected') and never says it joined (net.joined false)
//   W4 it didn't redial: one join reached the server for this page load
//   W5 (old-x, early socket) still there after the splash's 45 s ceiling, and no "go in anyway" into an empty world
// and, on a world that exists (here, founded by keeper):
//   W6 an early socket whose join was NOT the page's (it asked for "nope") is refused: that refusal is not the page's
//      answer — the page connects fresh and joins (review r3 F6: "the early socket is never an authority")
//   W7 a FULL world (access max) is a transient refusal: the words are shown but the splash isn't pinned, and the page
//      gets in by itself once there is room (review r3 F6)
//   W8 while it stays full, the redials back off (a doubling jittered window: with the jitter pinned, each wait longer), not every 5 s in step (review r4 F5)
//   W9 an agent (mcpl/agent.ts) dialling a full world waits and dials again too, and gets in when a seat frees (r4 C2)
//   W10 a guest at an old-format world gets nope's answer (world-unavailable) and no old-format splash; W10b the doc's setup-link words
//   W11 the operator's splash: Upgrade world… → the report → Back up and upgrade → the backup and the rollback command
//   W12 the world's owner's splash (signed in as "author", its owner by name, not an operator) offers Upgrade world… too; another name is told world-unavailable
// Run under the house guards (a host's own script, outside this repo): code/scripts/eido-probe.sh -C <worktree> -t 300 test/protocol/refused-join-check.ts
// @ts-nocheck
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { OLD_FORMAT_SPLASH } from "../../shared/old-format.js";
import { scratchBench, mkCheck } from "../harness/harness.ts";
import { tryUntil, pause } from "../gate/wait.ts";
import { helloOf } from "../../shared/protocol/hello.js";

process.env.AGENT_BODY_ENGINE = "verlet";
// any first-protocol log will do (a v1 world is recognised by its genesis line): the repo's own fixture unless V1_LOG names one
const V1 = process.env.V1_LOG ?? path.resolve(import.meta.dir, "../fixtures/v1-worlds/01-build/log.jsonl");
// the sessions: a signed-in server operator (SERVER_OPERATORS: old-x's W1–W5, W11), the fixture world's owner by name and
// another account (W12); every other row is a guest
const OP_SID = "e".repeat(64), AUTHOR_SID = "f".repeat(64), VEE_SID = "9".repeat(64), SESS = path.join(fs.mkdtempSync(path.join(process.env.PROTOCOL_SCRATCH ?? os.tmpdir(), "refusedjoin-sess-")), "sessions.json");
fs.writeFileSync(SESS, JSON.stringify({ [OP_SID]: { sub: "human:test:op", name: "Opal", scopes: ["worlds:join"], exp: Date.now() + 3600_000 },
  [AUTHOR_SID]: { sub: "human:test:author", name: "author", scopes: ["worlds:join"], exp: Date.now() + 3600_000 },
  [VEE_SID]: { sub: "human:test:vee", name: "Vee", scopes: ["worlds:join"], exp: Date.now() + 3600_000 } }), { mode: 0o600 });
const { evalJson, cdp, cleanup, die, BASE, SCRATCH } = await scratchBench("refusedjoin", { worlds: ["here"], owner: "keeper", serverEnv: { TRUST_NAMES: "1", SERVER_OPERATORS: "human:test:op", SESSIONS_PATH: SESS, BACKUPS_DIR: "" },
  prepare: (scratch) => {
    // a first-protocol log, cut to its first lines (a v1 world is recognised by its genesis line); old-y is W11's to upgrade
    const lines = fs.readFileSync(V1, "utf8").split("\n").slice(0, 200).filter(Boolean);
    for (const n of ["old-x", "old-y"]) { const d = path.join(scratch, "worlds", n); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, "log.jsonl"), lines.join("\n") + "\n"); }
  },
});
const { check: check0, tally } = mkCheck();
const check = (name: string, ok: any, detail?: any) => check0(name, !!ok, detail === undefined ? "" : typeof detail === "string" ? detail.slice(0, 500) : (JSON.stringify(detail) ?? "").slice(0, 500));

const answered = (tag: string, url: string) => tryUntil(`${tag}: the server has accepted or refused the page's join`, () => evalJson(`location.href === ${JSON.stringify(url)}
  && import('/lib/net.js').then((m) => m.net.status === 'rejected' || m.net.joined)`).catch(() => false), { ms: 120_000, step: 250 });
// what the server says to a joiner of each world (a plain socket: the source of truth for the words)
const serverSays = (world: string) => new Promise<{ error: string; code: number; reason: string }>((res) => {
  const ws = new WebSocket(BASE.replace("http", "ws") + "/ws"); let error = "";
  ws.onopen = () => ws.send(JSON.stringify({ type: "join", world, id: "probe", avatar: "", replica: true, hello: helloOf() }));
  ws.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); if (m.type === "error") error = m.error; };
  ws.onclose = (ev) => res({ error, code: ev.code, reason: ev.reason });
});

try {
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: `window.__joins = 0; { const send = WebSocket.prototype.send; WebSocket.prototype.send = function (d) { try { if (JSON.parse(d)?.type === 'join') __joins++; } catch {} return send.call(this, d); }; }` });
  // W0: with the hello required, the page's own joins get in: the early socket (adopted: one join) and net.js's fresh connect
  for (const early of [true, false]) {
    await cdp.send("Page.navigate", { url: `${BASE}/?world=here&name=T0${early ? "" : "&earlysock=0"}` });
    const probe = () => evalJson(`import('/lib/net.js').then((m) => ({ status: m.net.status, joined: m.net.joined, joins: window.__joins }))`).catch((e) => ({ err: String(e) }));
    const st: any = (await tryUntil("the page joins", async () => { const x: any = await probe(); return x?.joined ? x : null; }, { ms: 20000, step: 300 })) ?? await probe();
    check(`W0${early ? "" : "b"} the server (the hello always required) admits the page's ${early ? "early socket's" : "fresh (net.js)"} join: its hello is valid (one join, joined)`, st?.joined === true && st.joins === 1, st);
  }
  await cdp.send("Page.navigate", { url: "about:blank" });
  // old-x is shown to the operator (F23, Mica 11-05: an old world is said only to the operator and its owner; to a guest it is
  // world-unavailable, W10)
  await cdp.send("Network.enable", {});
  // W5's page: the splash's 45 s ceiling (boot.js) is run at 3 s, and the page says when it has run (no 48 s wait)
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: `if (/[?&]w5=1/.test(location.search)) { const st = window.setTimeout;
    window.setTimeout = function (f, ms, ...a) { if (ms === 45000 && typeof f === 'function') { window.__ceilingSeen = true; return st.call(this, () => { f(); window.__ceilingRan = true; }, 3000, ...a); } return st.call(this, f, ms, ...a); }; }` });
  for (const world of ["old-x", "nope"]) {
    const said = await serverSays(world);
    check(`(setup) ${world}: the server refuses with words and 4005`, said.code === 4005 && said.error.length > 10, said);
    for (const early of [true, false]) {
      const tag = `${world} ${early ? "early socket" : "fresh connect"}`;
      if (world === "old-x") await cdp.send("Network.setCookie", { name: "ew_sess", value: OP_SID, url: BASE });
      else await cdp.send("Network.deleteCookies", { name: "ew_sess", url: BASE });
      const url = `${BASE}/?world=${world}&name=${world === "old-x" ? "Opal" : "T"}${early ? "" : "&earlysock=0"}${world === "old-x" && early ? "&w5=1" : ""}`;
      await cdp.send("Page.navigate", { url });
      // on screen = in the page's text AND the topmost thing where it is drawn (a toast UNDER the splash is in the text
      // and invisible: that was the bug)
      const visible = `(() => { const want = ${JSON.stringify(world === "old-x" ? OLD_FORMAT_SPLASH : said.error)};
        const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n;
        while ((n = w.nextNode())) { if (!n.textContent.includes(want)) continue; const host = n.parentElement; const r = host.getBoundingClientRect();
          if (r.width < 1 || r.height < 1 || getComputedStyle(host).visibility === 'hidden') continue;
          const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); if (top && (host === top || host.contains(top) || top.contains(host))) return true; }
        return false; })()`;
      const replied = await answered(tag, url);
      const seen = !!(await tryUntil(`${tag}: the refusal is on screen`, () => evalJson(visible).catch(() => false), { ms: 20000, step: 250 }));
      await pause("the refusal must outlast a toast's life on screen", 6000);
      const stays = !!(await evalJson(visible).catch(() => false));
      const st = await evalJson(`import('/lib/net.js').then((m) => ({ status: m.net.status, joined: m.net.joined, joins: window.__joins,
        toasts: [...document.querySelectorAll('.toast')].map((t) => t.textContent.slice(0, 160)),
        badLink: /is not a valid world name/.test(document.body.innerText) }))`).catch((e) => ({ err: String(e) }));
      check(`W1 ${tag}: the join is answered, and the refusal is on screen and still there 6 s later`, !!replied && seen && stays, { replied: !!replied, seen, stays, ...st });
      check(`W2 ${tag}: no "not a valid world name" (the link is fine)`, st.badLink === false, st);
      check(`W3 ${tag}: the client is refused (status 'rejected'), never joined`, st.status === "rejected" && st.joined === false, st);
      check(`W4 ${tag}: no redial (one join sent)`, st.joins === 1, st);
      if (world === "old-x" && early) {   // the splash's 45 s ceiling and its "go in anyway" never lift it onto an empty world
        const ran = await tryUntil("the splash's ceiling has run", () => evalJson(`window.__ceilingSeen && window.__ceilingRan ? true : null`).catch(() => null), { ms: 10000, step: 250 });
        check(`(W5 setup) ${tag}: the page armed the splash's 45 s ceiling, and it has run`, ran === true, { ran });
        // read after the ceiling: the skip is offered AT the ceiling, so a read before it can't see it
        const skip = await evalJson(`(() => { const b = document.querySelector('.sp-skip'); return !!b && getComputedStyle(b).display !== 'none' && getComputedStyle(b).pointerEvents !== 'none'; })()`).catch(() => null);
        const late = !!(await evalJson(visible).catch(() => false));
        check(`W5 ${tag}: still on screen past the splash's 45 s ceiling, with no "go in anyway"`, late && skip === false, { late, skipOffered: skip });
      }
    }
  }
  await cdp.send("Network.deleteCookies", { name: "ew_sess", url: BASE });
  // W6: the early socket's join differs from the page's (here: it asked for "nope"); its refusal must not be the page's
  {
    const said = await serverSays("nope");
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: `if (/[?&]w6=1/.test(location.search)) {
      let first = true; const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (d) { try { const m = JSON.parse(d); if (first && m?.type === 'join') { first = false; m.world = 'nope'; d = JSON.stringify(m); } } catch {} return send.call(this, d); };
      let held = null; Object.defineProperty(globalThis, '__ewEarlySocket', { configurable: true, get() { return held; }, set(v) { if (v && v.sent) v.sent.world = 'nope'; held = v; } }); }` });
    await cdp.send("Page.navigate", { url: `${BASE}/?world=here&name=T6&w6=1` });
    const probe6 = () => evalJson(`import('/lib/net.js').then((m) => ({ status: m.net.status, joined: m.net.joined, joins: window.__joins, early: !!window.__ewEarlySocket || null,
      refusalShown: document.body.innerText.includes(${JSON.stringify(said.error)}) }))`).catch((e) => ({ err: String(e) }));
    const st: any = (await tryUntil("W6: the page connects fresh and joins", async () => { const v: any = await probe6(); return v?.joined ? v : null; }, { ms: 20000, step: 300 })) ?? await probe6();
    check(`W6 here: an early refusal for a join the page didn't send ("nope") is discarded — the page connects fresh and joins`,
      st?.joined === true && st.joins === 2 && !st.refusalShown, st);
  }
  // W7: a full world is transient — not pinned, and the page gets in once there is room
  {
    const { WorldAgent } = await import("../../mcpl/agent.ts");
    const keeper: any = new WorldAgent({ name: "keeper", world: "here", url: BASE.replace("http", "ws") + "/ws" });
    await keeper.connect();
    const set: any = await keeper.request("set", { id: "@world", component: "access", value: { join: "anyone", max: 1 } });
    const full = await serverSays("here");
    check("(setup) here is full: max 1, and keeper is in", set?.ok !== false && full.code === 4005 && /is full/.test(full.error), { set: JSON.stringify(set).slice(0, 200), full });
    await cdp.send("Page.navigate", { url: `${BASE}/?world=here&name=T7` });
    const probe = `import('/lib/net.js').then((m) => ({ status: m.net.status, joined: m.net.joined, joins: window.__joins,
      shown: !!document.querySelector('#splash:not(.gone) .sp-phase')?.textContent.includes(${JSON.stringify(full.error)}) }))`;   // the splash's own line: a toast under it holds the same words, unseen
    await tryUntil("W7: full-world message is shown", async () => { const v: any = await evalJson(probe).catch(() => null); return v?.shown ? v : null; }, { ms: 8000, step: 250 });
    // a splash repaint (a file's progress, a body that arrives) must leave the words up: one is made here, not left to chance
    await evalJson(`import('/lib/base.js').then((m) => (m.bus.emit('loading'), true))`);
    let st: any = await evalJson(probe).catch((e) => ({ err: String(e) }));
    check("W7 here (full): the server's words are shown, and the page is not refused for good (it will try again)",
      st?.shown === true && st.status !== "rejected" && st.joined === false, st);
    try { keeper.close(); } catch { /* gone */ }
    const t1 = Date.now();
    st = (await tryUntil("W7: page gets in once there is room", async () => { const v: any = await evalJson(probe).catch(() => null); return v?.joined ? v : null; }, { ms: 30000, step: 500 })) ?? await evalJson(probe).catch((e) => ({ err: String(e) }));
    check("W7 ...and once there is room it gets in by itself, no reload", st?.joined === true && st.joins >= 2, { ...st, waited: Date.now() - t1 });
    // W9 (review r4 claims C2): an AGENT dialling a full world waits too — refused in the server's words, it dials again by
    // itself (the same backoff, shared/redial.js) and gets in once a seat frees; it never gives the world up
    await cdp.send("Page.navigate", { url: "about:blank" });
    await pause("W7's page leaves: its seat is free for keeper", 1500);
    const keeper9: any = new WorldAgent({ name: "keeper", world: "here", url: BASE.replace("http", "ws") + "/ws" });
    await keeper9.connect();
    const ag9: any = new WorldAgent({ name: "A9", world: "here", url: BASE.replace("http", "ws") + "/ws" });
    let said9 = "";
    try { await ag9.connect(); said9 = "(joined)"; } catch (e) { said9 = String((e as Error)?.message ?? e); }
    check("W9 an agent dialling a full world: refused in the server's words, and it says it will try again (not closed for good)",
      said9.includes(full.error) && /trying again/.test(said9) && !ag9.closed, { said9, closed: ag9.closed });
    try { keeper9.close(); } catch { /* gone */ }
    const t9 = Date.now();
    await tryUntil("W9: agent gets in once a seat frees", () => ag9.joined, { ms: 20000, step: 250 });
    check("W9 ...and once a seat frees it gets in by itself", ag9.joined === true, { waited: Date.now() - t9, closed: ag9.closed });
    try { ag9.close(); } catch { /* gone */ }
  }
  // W8 (review r4 F5): while it stays full, the page's redials back off — each wait longer than the last (exponential, with
  // jitter: the page's Math.random is pinned to 0.5 here so the schedule is exact), not a fixed 5 s for as long as it's full.
  // The w8=1 init script records the exact ms net.js passes to setTimeout(connect, ...) and scales the real timer 10×
  // so 4 redials run in ~3 s instead of 25 s while proving both the exact scheduled waits and real growing wire gaps.
  {
    await cdp.send("Page.navigate", { url: "about:blank" });
    const { WorldAgent } = await import("../../mcpl/agent.ts");
    const keeper: any = new WorldAgent({ name: "keeper", world: "here", url: BASE.replace("http", "ws") + "/ws" });
    try {
      await keeper.connect();
      await keeper.request("set", { id: "@world", component: "access", value: { join: "anyone", max: 1 } });
      const full = await serverSays("here");
      check("(W8 setup) here is full again", full.code === 4005 && /is full/.test(full.error), full);
      const W8_SCALE = 10;
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: `if (/[?&]w8=1/.test(location.search)) { Math.random = () => 0.5;
        window.__joinAt = []; window.__redialMs = [];
        const st = window.setTimeout;
        window.setTimeout = function (f, ms, ...a) {
          if (typeof f === 'function' && (f.name === 'connect' || /\\bconnect\\s*\\(/.test(String(f))) && typeof ms === 'number' && ms >= 1000) {
            window.__redialMs.push(ms);
            return st.call(this, f, Math.round(ms / ${W8_SCALE}), ...a);
          }
          return st.call(this, f, ms, ...a);
        };
        const send = WebSocket.prototype.send; WebSocket.prototype.send = function (d) { try { if (JSON.parse(d)?.type === 'join') __joinAt.push(performance.now()); } catch {} return send.call(this, d); }; }` });
      await cdp.send("Page.navigate", { url: `${BASE}/?world=here&name=T8&w8=1` });
      let at: number[] = [];
      await tryUntil("W8: 4 redial attempts recorded", async () => { at = await evalJson(`window.__joinAt ?? []`).catch(() => []); return at.length >= 4; }, { ms: 20000, step: 200 });
      const redialMs: number[] = await evalJson(`window.__redialMs ?? []`).catch(() => []);
      const gaps = at.slice(1).map((t, i) => Math.round(t - at[i]));
      // the schedule the page must keep, from the shared rule itself at rand 0.5 (5000, 7500, 12500 ms today). Both the
      // scheduled delays passed to setTimeout(connect, ...) and the scaled wire gaps between joins must meet their bounds.
      const { redialer, REDIAL } = await import("../../shared/redial.js"); const R = redialer();
      const want = [0, 1, 2].map(() => R.next(REDIAL.full, () => 0.5));
      check("W8 here (stays full): the redials back off — each wait at least its scheduled, growing, wait", gaps.length >= 3 && redialMs.length >= 3
        && want[1] > want[0] * 1.2 && want[2] > want[1] * 1.2
        && want.every((w, i) => redialMs[i] >= w - 50 && gaps[i] >= Math.round(w / W8_SCALE) - 50), { gaps, redialMs, want });
      await cdp.send("Page.navigate", { url: "about:blank" });
    } finally { try { keeper.close(); } catch { /* gone */ } }
  }
  // W10 (F23, Mica 11-05): a guest at an old-format world is told what a missing world tells them: the server's bytes are the
  // same as nope's, and the page shows that sentence, with no old-format splash, doc link or Upgrade world…
  {
    const old = await serverSays("old-x"), none = await serverSays("nope");
    const url = `${BASE}/?world=old-x&name=T10&earlysock=0`;
    await cdp.send("Page.navigate", { url });
    const probe = `(() => { const s = document.getElementById('splash'); return { text: document.body.innerText, doc: !!s?.querySelector('a.sp-up-doc'), review: !!s?.querySelector('.sp-up-review'), who: !!s?.querySelector('.sp-up-who') }; })()`;
    const replied = await answered("W10 old-x as a guest", url);
    const st: any = await tryUntil("the guest's refusal is shown", async () => { const v = await evalJson(probe).catch(() => null); return v?.text?.includes(old.error) ? v : null; }, { ms: 20000, step: 250 });
    check("W10 old-x as a guest: the join is answered; the server answers as for nope (world-unavailable, the same words and close but the name), and the page shows that sentence with no old-format splash, doc link or Upgrade world…",
      !!replied && old.error === none.error.replace("nope", "old-x") && old.code === none.code && old.reason === none.reason && /No accessible world named old-x\./.test(old.error)
      && !!st && !st.text.includes(OLD_FORMAT_SPLASH) && !st.doc && !st.review && !st.who, { replied: !!replied, old, none, st: st && { ...st, text: st.text.slice(0, 200) } });
    // W10b: the splash's "if you run this server" line (IF_YOU_RUN_IT) was for a guest; no one who is told a world is old-format
    // lacks the way in now. The doc still opens with those two lines (R 10-28)
    const doc = await fetch(new URL("/docs/TRANSLATING-OLD-WORLDS.md", BASE)).then(async (r) => ({ status: r.status, text: (await r.text()).slice(0, 400) })).catch((e) => ({ err: String(e) }));
    check("W10b the doc (served) opens with the way in: the setup link if you run the server, else ask whoever runs it (R 10-28)", doc?.status === 200 && /Translating a first-protocol world/.test(doc.text)
      && /^# Translating[^\n]*\n\nIf you run this server, open the setup link printed in its console \(or add your account to `SERVER_OPERATORS`\)\.\nOtherwise ask whoever runs it\.\n/.test(doc?.text ?? ""), doc);
  }
  // W11: the operator's splash: Upgrade world… → the report → Back up and upgrade (the only action) → the backup and the rollback command
  {
    await cdp.send("Network.enable", {});
    await cdp.send("Network.setCookie", { name: "ew_sess", value: OP_SID, url: BASE });
    await cdp.send("Page.navigate", { url: `${BASE}/?world=old-y&name=Opal&earlysock=0` });
    const shows = (js: string, ms = 30000) => tryUntil(`the page shows ${js.slice(0, 60)}`, () => evalJson(js).catch(() => null), { ms, step: 250 });
    const btn = await shows(`(() => { const b = document.querySelector('#splash .sp-up-review'); if (!b) return null; const r = b.getBoundingClientRect(); const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); const doc = document.querySelector('#splash a.sp-up-doc'); return { text: b.textContent, top: top === b, first: !!doc && !!(b.compareDocumentPosition(doc) & Node.DOCUMENT_POSITION_FOLLOWING) }; })()`);
    check("W11b the operator's Upgrade world… comes before the How upgrading works link (R 10-28)", btn?.first === true, btn);
    check("W11d the operator's splash doesn't tell them to find the setup link", (await evalJson(`!!document.querySelector('#splash .sp-up-who')`).catch(() => null)) === false);
    await evalJson(`(document.querySelector('#splash .sp-up-review')?.click(), true)`).catch(() => null);
    const rep = await shows(`(() => { const r = document.querySelector('#splash .sp-up-report'); if (!r) return null; return { text: r.innerText, buttons: [...document.querySelectorAll('#splash .sp-up-area button')].map((b) => b.textContent) }; })()`, 60000);
    check("W11 old-y as the operator: Upgrade world… (on top) shows the report — carried, mapped, unmapped, dropped, refused, each counted, and its hash — and Back up and upgrade is the only action",
      btn?.text === "Upgrade world…" && btn.top && /Carried \(\d+\)/.test(rep?.text ?? "") && /Mapped \(\d+\)/.test(rep.text) && /Unmapped[^\n]*\(\d+\)/.test(rep.text) && /Dropped by design \(\d+\)/.test(rep.text) && /Refused \(0\)/.test(rep.text)
      && /report [0-9a-f]{64}/.test(rep.text) && JSON.stringify(rep.buttons) === JSON.stringify(["Back up and upgrade"]), { btn, rep: rep && { ...rep, text: rep.text.slice(0, 300) } });
    await evalJson(`(document.querySelector('#splash .sp-up-go')?.click(), true)`).catch(() => null);
    const done = await shows(`(() => { const d = document.querySelector('#splash .sp-up-done'); return d ? { backup: d.querySelector('.sp-up-backup')?.textContent, rollback: d.querySelector('.sp-up-rollback')?.textContent, enter: !!d.querySelector('.sp-up-enter'), head: document.querySelector('#splash .sp-phase')?.textContent, doc: !!document.querySelector('#splash a.sp-up-doc'), enterFirst: d.firstElementChild?.classList.contains('sp-up-enter') } : null; })()`, 120000);
    check("W11c after the upgrade the old-world words and the doc link are gone, and Enter the world comes first (R 10-28)", done?.head === 'Upgraded. The world is ready.' && done.doc === false && done.enterFirst === true, done);
    const onDisk = done?.backup ? fs.existsSync(path.join(done.backup, "SHA256SUMS")) && fs.existsSync(path.join(done.backup, "log.jsonl")) : false;
    check("W11 …Back up and upgrade: the result names the verified backup (on disk, with SHA256SUMS) and the rollback command, and old-y is a world now",
      onDisk && /^\S*backups\/old-y-\d{8}T\d{6}Z$/.test(done.backup.split(path.sep).join("/")) && /world\.ts rollback old-y/.test(done.rollback ?? "") && done.enter && fs.existsSync(path.join(SCRATCH, "worlds", "old-y", "world.jsonl")), done);
    await cdp.send("Network.deleteCookies", { name: "ew_sess", url: BASE });
  }
  // W12: the world's owner (the fixture's grant to "author", a name main recorded no account for) is offered the upgrade too
  {
    const btnOf = async (sid: string, name: string) => { await cdp.send("Network.setCookie", { name: "ew_sess", value: sid, url: BASE });
      await cdp.send("Page.navigate", { url: `${BASE}/?world=old-x&name=${name}&earlysock=0` });
      const st: any = await tryUntil(`${name}'s old-format splash`, () => evalJson(`(() => { const s = document.getElementById('splash'); return s?.querySelector('a.sp-up-doc') ? { review: s.querySelector('.sp-up-review')?.textContent ?? null } : null; })()`).catch(() => null), { ms: 20000, step: 250 });
      await cdp.send("Network.deleteCookies", { name: "ew_sess", url: BASE }); return st; };
    const own = await btnOf(AUTHOR_SID, "author");
    await cdp.send("Network.setCookie", { name: "ew_sess", value: VEE_SID, url: BASE });
    await cdp.send("Page.navigate", { url: `${BASE}/?world=old-x&name=Vee&earlysock=0` });
    const other: any = await tryUntil("Vee's refusal is shown", () => evalJson(`(() => { const t = document.body.innerText; return /No accessible world named old-x\./.test(t) ? { doc: !!document.querySelector('#splash a.sp-up-doc'), review: !!document.querySelector('#splash .sp-up-review') } : null; })()`).catch(() => null), { ms: 20000, step: 250 });
    await cdp.send("Network.deleteCookies", { name: "ew_sess", url: BASE });
    check("W12 old-x signed in as its owner by name (author, not an operator): the splash offers Upgrade world…; signed in as Vee, the world is unavailable (F23: no old-format splash, no button)",
      own?.review === "Upgrade world…" && other && other.doc === false && other.review === false, { own, other });
  }
} catch (e) { check("the run threw", false, String(e?.stack ?? e)); }
console.log(`[refusedjoin-check] ${tally.passed} passed, ${tally.failed} failed${tally.note()}`);
await cleanup(tally.failed ? 1 : 0);
process.exit(tally.failed ? 1 : 0);
