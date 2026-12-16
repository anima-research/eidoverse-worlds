// test/harness/reply-tripwire.ts — the reader's harness tripwire (PROTOCOL §7, Perception and inspection). Imported for its
// effect (fixture-ids.ts imports it, so every in-process suite that seeds fixtures runs under it). Every reply the
// authority gives a reader without inspect is searched for what that reader can't perceive:
//   - the id of a thing they can't perceive (in the fold before the request or after it): as a whole string value, as a
//     key of the one reply keyed by things (wait's inFlight; every other key is a field's name), as a script acting from it ("script:<id>", the thing there or gone), or as a word inside text ("wallx is
//     between you…");
//   - a name such a thing holds (a socket's name, what it accepts), the same ways, when nothing they perceive says it too
//     (a field the authority fills from its own words, perceive.js WORD_FIELDS, isn't searched as a whole value);
//   - a hidden value: text a builder wrote (8+ characters, not an identifier or a hash) that only a thing they can't
//     perceive, or a component of a seen thing that is inspection, holds.
// A word inside text is a hit only when it isn't the authority's own vocabulary (a word in shared/'s source: "door",
// "around", "left", "drive" are words a reply says anyway) and no perceived thing's text holds it ("stone" in a visible
// "stone wall"), so a world whose ids are such words is checked by value and key only. The reply is the one the verb gave, before the dispatch put back the names the asker gave in its typed id
// arguments (authority.js unalias): such an id never reaches the verb, which answers as for a missing one. A word the
// asker sent in a free argument isn't a hit inside text, nor as a whole value in the field that echoes that argument
// (perceive.js ECHO, echoesIn: help's verb, use's action); anywhere else it is.
// Each hit prints a TRIPWIRE line at once and fails the process at exit; a row reads and resets the hits itself.
// Not searched: positions and other numbers, frames a server sends beside replies (perceive-check's rows), a thing deleted
// before the request (a script acting from one is).
// @ts-nocheck
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { watchReplies } from "../../shared/protocol/authority.js";
import { ECHO, WORD_FIELDS, echoesIn, perceivable, perceivedComp, perceivedRecord } from "../../shared/protocol/perceive.js";

/** Every string in a request's arguments. */
function namedIn(v: any, out = new Set<string>()) {
  if (typeof v === "string") out.add(v);
  else if (Array.isArray(v)) for (const x of v) namedIn(x, out);
  else if (v && typeof v === "object") for (const x of Object.values(v)) namedIn(x, out);
  return out;
}

const HITS: any[] = [];
// the tripwire's own passes over a world aren't the request's work: a suite that counts whole-world reads (test/gate/counted.ts
// wraps Object.keys while a request runs) counts only the authority's, so the tripwire walks with the functions as loaded
const KEYS = Object.keys;
export const tripwireHits = () => HITS.slice();
export const tripwireReset = () => { HITS.length = 0; };

const WORD = /[A-Za-z0-9_-]+/g;
// every word in shared/'s source: what a reply may say whatever the world holds
let VOCAB: Set<string> | null = null;
function vocab() { if (VOCAB) return VOCAB; VOCAB = new Set();
  const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name);
    if (e.isDirectory()) { if (e.name !== "node_modules") walk(p); continue; }
    if (/\.(js|ts|json)$/.test(e.name)) for (const t of fs.readFileSync(p, "utf8").match(WORD) ?? []) VOCAB.add(t); } };
  walk(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../shared"));
  return VOCAB; }

// text a builder wrote: 8+ characters, and not an identifier, a component or kind name, or a content hash
const valueLike = (s: string) => s.length >= 8 && !/^[a-z0-9_:/.@-]+$/.test(s);
function strings(v: any, out: Set<string>) {
  if (typeof v === "string") out.add(v);
  else if (Array.isArray(v)) for (const x of v) strings(x, out);
  else if (v && typeof v === "object") for (const x of Object.values(v)) strings(x, out);
  return out;
}

/** What `sees` can't perceive, in the fold before and after the request: the ids, the names such things hold (`words`),
 *  and the hidden values. */
function secretsOf(st0: any, st1: any, sees: (id: string) => boolean, holdsOf: (id: string) => boolean) {
  const ids = new Set<string>(), words = new Set<string>(), vals = new Set<string>();
  const unseenIn = (st: any, now: boolean) => { for (const id of KEYS(st?.entities ?? {})) {
    const hidden = id !== "@world" && (now ? !sees(id) : !perceivable(st, id) && !holdsOf(id) && !sees(id));
    const c = st.entities[id].c;
    if (hidden) { ids.add(id); strings(c, vals); strings(c, words); continue; }
    for (const [k, x] of Object.entries(c)) if (!perceivedComp(id, k)) strings(x, vals); } };
  unseenIn(st0, false); unseenIn(st1, true);
  // what any perceived thing says isn't a secret (two things with one label, one of them hidden)
  const told = new Set<string>();
  for (const st of [st0, st1]) if (st) for (const id of KEYS(st.entities)) { const c = perceivedRecord(st, id, { all: false }); if (c) { told.add(id); strings(c, told); } }
  for (const x of [...vals]) if (!valueLike(x) || told.has(x) || ids.has(x)) vals.delete(x);
  const V = vocab();
  for (const x of [...words]) if (!/^[A-Za-z0-9_-]{3,}$/.test(x) || told.has(x) || ids.has(x) || V.has(x)) words.delete(x);
  // and a word inside what they perceive ("stone" in a visible "stone wall") is one a reply may say
  const toldWords = new Set<string>(); for (const x of told) for (const t of x.match(WORD) ?? []) toldWords.add(t);
  return { ids, words, vals, toldWords };
}

/** Every place a reply says what it mustn't: [path, what]. `sent` is the asker's free words (and each word inside one),
 *  `scriptHidden` whether a script acting from a thing is one they can't perceive. */
export function leaksIn(reply: any, { ids, words, vals, toldWords }: any, sent: Set<string>, scriptHidden: (id: string) => boolean, echoes: Map<string, Set<string>> = new Map()) {
  const hits: [string, string][] = [], V = vocab(), named = (x: string) => ids.has(x) || words.has(x);
  const walk = (v: any, at: string, echo: string | null, word = false) => {
    if (typeof v === "string") {
      if (echo && echoes.get(echo)?.has(v)) return;
      if (named(v) && !word) hits.push([at, `${ids.has(v) ? "id" : "name"} ${v}`]);
      else if (v.startsWith("script:") && scriptHidden(v.slice(7))) hits.push([at, `script of ${v.slice(7)}`]);
      else { for (const t of v.match(WORD) ?? []) if (named(t) && !sent.has(t) && !V.has(t) && !toldWords.has(t)) hits.push([at, `${ids.has(t) ? "id" : "name"} ${t} in text`]);
        for (const m of v.matchAll(/script:([A-Za-z0-9_-]+)/g)) if (scriptHidden(m[1]) && !sent.has(m[1])) hits.push([at, `script of ${m[1]} in text`]); }
      for (const x of vals) if (v.includes(x) && ![...sent].some((s) => s.includes(x))) hits.push([at, `value ${JSON.stringify(x.slice(0, 40))}`]);
      return; }
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${at}[${i}]`, null)); return; }
    if (v && typeof v === "object") { const top = at === "" || at === ".refused";
      for (const [k, x] of Object.entries(v)) { if (at === ".inFlight" && named(k)) hits.push([`${at}.${k}`, `${ids.has(k) ? "id" : "name"} ${k} as a key`]); walk(x, `${at}.${k}`, top && ECHO.has(k) ? k : null, WORD_FIELDS.has(k)); } }
  };
  walk(reply, "", null);
  return hits;
}

function watch({ w, actor, verb, args, reply, sees, before }) {
  const st1 = w.state(), holdsOf = (id: string) => w.presence?.holds?.[id]?.by === actor;
  const secrets = secretsOf(before, st1, sees, holdsOf);
  // the asker's free words, and each word inside one (a role they named, roles:<word>, comes back in its text)
  const sent = new Set<string>(); for (const x of namedIn(args ?? {})) { sent.add(x); for (const t of x.match(WORD) ?? []) sent.add(t); }
  // a script acting from a thing they don't perceive, there or gone, is @world's (perceive.js actorSeen)
  const ever = w.everIds?.(), scriptHidden = (id: string) => id !== "@world" && !sees(id) && (Object.hasOwn(st1.entities, id) || !!ever?.has(id));
  for (const [at, what] of leaksIn(reply, secrets, sent, scriptHidden, echoesIn(args ?? {}))) {
    const hit = { actor, verb, at, what, reply: JSON.stringify(reply).slice(0, 400) };
    HITS.push(hit);
    console.log(`TRIPWIRE ${actor} ${verb}: ${what} at ${at || "(reply)"} | ${hit.reply}`);
  }
}
/** Arm the tripwire on an authority module (a suite run against another tree's shared/ arms that one): false when it has
 *  no watchReplies. */
export const tripwireOn = (D: any) => (typeof D?.watchReplies === "function" ? (D.watchReplies(watch), true) : false);
watchReplies(watch);
process.on("exit", (code) => { if (HITS.length && code === 0) { console.log(`TRIPWIRE ${HITS.length} hit(s): a reply to a reader without inspect named what they can't perceive`); process.exitCode = 1; } });
