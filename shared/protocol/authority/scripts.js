import { isEntityId, isComponent, jcs, utf8Len, REDACTED } from "../fold.js";
import { COMPONENTS, registered, baseOf } from "../component-spec.js";
import * as SR from "../script-rules.js";
import { instanceProblem, effectFor, effectBlobName, effectProblem, EFFECT_KIND, ESSENTIAL_NAMES, isEssential, unchangedStoredAt } from "../../particle-effects.js";
import { UP } from "./ctx.js";
import { refuse, said } from "./refuse.js";
import { VOLATILE, cascadeOf, copiedPrevOf, isE, opsQuiet } from "./storage.js";
import { descendants } from "./math.js";
import { backward, creatorOf, entryBy, isScriptActor, may, roleOf, wcOf, youHold } from "./rights.js";
import * as Roles from "../roles.js";
const guess = (...a) => UP.guess(...a);
const lacks = (...a) => UP.lacks(...a);
const nearMiss = (...a) => UP.nearMiss(...a);
const needWords = (...a) => UP.needWords(...a);

const SCRIPTS = { max: 12, budget: 600, rate: 6, depth: 8, fails: 5, run: true, cpu: SR.LIMITS.cpu, runs: SR.LIMITS.runs };
const OWNER_SCRIPT_FIELDS = ["run", "max", "budget", "cpu"];
/** This server's defaults for script-settings' fields, and the most an owner may set (live: an operator may change SCRIPTS). */
export const scriptDefaults = () => Object.fromEntries(OWNER_SCRIPT_FIELDS.map((k) => [k, SCRIPTS[k]]));
export const scriptCeiling = () => ({ max: 64, budget: SCRIPTS.budget, cpu: SCRIPTS.cpu });
/** An operator's (and a test's) script configuration; returns what it was, to restore. Never a world's. */
export function setScriptConfig(over = {}) { const was = { ...SCRIPTS }; Object.assign(SCRIPTS, over); return was; }
const ownScriptSettings = (st) => { const c = st.entities["@world"]?.c["script-settings"]; return c && typeof c === "object" && !Array.isArray(c) && c !== REDACTED ? c : {}; };
const scriptsCfg = (st) => { const own = ownScriptSettings(st);
  const out = { ...SCRIPTS }; for (const k of OWNER_SCRIPT_FIELDS) if (own[k] !== undefined) out[k] = own[k];
  for (const [k, top] of Object.entries(scriptCeiling())) if (Number.isFinite(out[k]) && out[k] > top) { if (own[k] !== undefined) (out.capped ??= {})[k] = out[k]; out[k] = top; }
  return out; };
const limitWhose = (st, cfg, k) => (cfg.capped?.[k] !== undefined ? `this server's ceiling: the owner's @world.script-settings.${k} asks ${cfg.capped[k]}, and this server caps it`
  : ownScriptSettings(st)[k] !== undefined ? `which the world's owner sets in @world.script-settings.${k}`
  : cfg[k] < scriptCeiling()[k] ? `this server's default, which the world's owner may raise in @world.script-settings.${k} up to ${scriptCeiling()[k]}`
  : `this server's limit, which the world's owner may lower in @world.script-settings.${k} but not raise`);
const BODY_EFFECTS = COMPONENTS.script.itemEnums["scope.bodies"];
const SCRIPT_EVENTS = COMPONENTS.script.itemEnums.on.filter((e) => !e.endsWith(":*"));
const scopeIds = (st, id, ids) => (ids === "self" ? [id] : ids === "subtree" ? [id, ...descendants(st, id)] : Array.isArray(ids) ? ids.map((x) => (x === "self" ? id : x)) : []);
const inComps = (comps, c) => typeof c === "string" && comps.some((p) => p === c || (p.endsWith(":*") && c.startsWith(p.slice(0, -1))));
const sampleOf = (p) => (p.endsWith(":*") ? p.slice(0, -1) + "x" : p);
function scriptRights(w, st, cap, op, at, made) {
  if (op.op === "create") { if (!cap.create) refuse("scope", `${cap.key} doesn't declare create: true`, "its scope is data: what it may touch is fixed at install"); (cap.made ??= new Set()).add(op.id); }
  else { const mine = cap.ids.includes(op.id) || cap.made?.has(op.id);
    const root = op.comp === "object-root" && cap.made?.has(op.id);   // the root on what it makes (scriptrules stampRoots)
    if (!mine || (op.comp !== undefined && !root && !inComps(cap.comps, op.comp)) || (op.comp === undefined && !cap.made?.has(op.id)))
      refuse("scope", `${cap.key} on ${cap.id} may change only ${cap.comps.join("/") || "nothing"} of ${cap.ids.join(", ") || "nothing"}, not ${op.op} ${at}`, "a script acts only inside the scope it declared at install"); }
  const r = roleOf(st, cap.sponsor); const need = lacks(w, st, cap.sponsor, op, new Set([...(made ?? []), ...(cap.made ?? [])]), { viaCap: true });
  if (need) refuse("rights", `${cap.key}'s sponsor ${said(cap.sponsor)} can't change ${at} any more (${r} now; it needs ${needWords(need)})`, "dormant: a behaviour has its sponsor's rights now, never more (§8). An owner may adopt it: adopt {id, script}");
}
// particles: the instance names an effect (an Essential, or a document stored in this world's blobs), and its
// params are ones that document declares, within their bounds, with the effect still within EFFECT_LIMITS once they're
// applied. The first protocol's flat bag is read in older values (PROTOCOL §4: a stored value is read forever) and never
// taken in a write: its spelling would be a second way to say one thing. A held thing's fx carries a particles value too.
function particlesCheck(w, op) {
  const prev = copiedPrevOf(op) ?? null;
  const one = (v, at, prevV) => { if (!v || typeof v !== "object" || Array.isArray(v)) return;
    const b = isEssential(v.effect) ? null : effectBlobName(v.effect); let doc = null;
    if (b) { try { doc = w.getBlob(b); } catch { }
      if (doc && (doc.kind !== EFFECT_KIND || effectProblem(doc))) refuse("shape", `${at}.effect: ${b} isn't a particle effect this protocol runs (${doc.kind !== EFFECT_KIND ? "not a particle-effect document" : effectProblem(doc)})`, "upload {effect: {kind: 'particle-effect', v: 1, emitters: [...]}} stores one and says why it can't"); }
    else doc = effectFor(v.effect);
    const bad = instanceProblem(v, doc, { allowAt: unchangedStoredAt(v, prevV) });
    if (bad) refuse(b && !doc ? "not-found" : /^params\.[\w-]+ is (a number|\[x, y, z\])/.test(bad) || /out of bounds/.test(bad) ? "bounds" : "shape", `${at}: ${bad}`, `PROTOCOL §4 (effects are documents): {effect: '${ESSENTIAL_NAMES[0]}'} or an uploaded effect's address; schema {component: 'particles'} lists the Essentials and their params`,
      b && !doc ? undefined : { didYouMean: typeof v.effect === "string" && !b ? guess(v.effect, ESSENTIAL_NAMES) : [] }); };
  if (baseOf(op.comp) === "particles") one(op.value, `${op.id}.${op.comp}`, prev);
  if (baseOf(op.comp) === "grabbable" && op.value?.fx?.particles) one(op.value.fx.particles, `${op.id}.${op.comp}.fx.particles`, prev?.fx?.particles);
}
function uploadEffect(w, actor, a) {
  if (!may(w.state(), actor, "build")) refuse("rights", `storing a particle effect needs build; ${youHold(w.state(), actor)}`, "ask the world's owner", { needs: "build" });
  { const now = w.now(), U = ((w.presence.uploads ??= {})[actor] ??= []).filter((t) => now - t < 60000); w.presence.uploads[actor] = U;
    if (U.length >= SR.LIMITS.uploads) refuse("rate", `${said(actor)} has uploaded ${U.length} documents in the last minute; at most ${SR.LIMITS.uploads}`, "slow down");
    U.push(now); w.presenceDirty = true; }
  const bad = effectProblem(a.effect);
  if (bad) refuse(/ is reserved: not built yet/.test(bad) ? "reserved" : "shape", `effect: ${bad}`, "PROTOCOL §4 (effects are documents): {kind: 'particle-effect', v: 1, emitters: [{spawn: {amount, lifetime}, …}], params?}; effect {name: 'fire'} shows an Essential's");
  if (a.dry) return { ok: true, dry: true, note: "a particle effect this protocol runs; nothing stored" };
  const h = w.putBlob(a.effect);
  return { ok: true, effect: h, next: `set {id, component: 'particles', value: {effect: '${h}'}}` };
}
function installCheck(w, st, s, who, op) {
  const { actor, cap } = who; const installer = cap?.kind === "script" ? cap.sponsor : cap?.kind === "reaction" ? cap.author : actor;
  const role = roleOf(st, installer), cfg = scriptsCfg(st), v = op.value, at = `${op.id}.${op.comp}`;
  if (!may(st, installer, "scripts")) refuse("rights", `installing a script here needs the scripts permission; ${said(installer)} holds ${Roles.roleWords(wcOf(st), role)}`, "the role's scripts permission says who may (the owner sets it in role-defs)", { needs: "scripts" });
  if (typeof v.src !== "string" || !/^sha256:[0-9a-f]{64}$/.test(v.src)) refuse("shape", `${at}.src must be a blob name sha256:<64 hex>`, "upload {text} stores the source and returns its name");
  let blob = null; try { blob = w.getBlob(v.src); } catch { }
  if (!blob) refuse("not-found", `${at}.src: no blob ${v.src} here`, "upload {text} first");
  if (blob.lang !== SR.LANG || typeof blob.text !== "string") refuse("shape", `${at}.src isn't JavaScript source ({lang: '${SR.LANG}', text})`, "upload {text}");
  const dirty = SR.hygiene(blob.text); if (dirty) refuse(dirty.code, `${at}: ${dirty.reason}`, dirty.fix ?? "refused at install: reviewers must see what runs");
  w.scripts?.warm?.();
  const syn = w.scripts?.checkSyntax?.(blob.text); if (syn) refuse("syntax", `${at}: ${syn.why}`, "fix the source, upload it again and set the new src (docs/guide/SCRIPTS.md shows the API); a dry run tests only an installed script");
  const sc = v.scope; if (!sc || typeof sc !== "object" || Array.isArray(sc)) refuse("shape", `${at} needs a scope {ids, comps}`, COMPONENTS.script.help);
  if (!(sc.ids === "self" || sc.ids === "subtree" || (Array.isArray(sc.ids) && sc.ids.length <= 32 && sc.ids.every((x) => x === "self" || isEntityId(x)))))
    refuse("shape", `${at}.scope.ids must be 'self', 'subtree' or up to 32 ids`, COMPONENTS.script.help);
  if (!Array.isArray(sc.comps) || sc.comps.length > 16 || !sc.comps.every((c) => typeof c === "string" && isComponent(sampleOf(c)))) refuse("shape", `${at}.scope.comps must be up to 16 component names ('name:*' for keyed)`, COMPONENTS.script.help);
  if (sc.bodies !== undefined && (!Array.isArray(sc.bodies) || sc.bodies.some((b) => !BODY_EFFECTS.includes(b)))) refuse("shape", `${at}.scope.bodies may name ${BODY_EFFECTS.join(", ")}`, "each lands only where that body's consent allows it (§5)");
  if (sc.create && sc.ids !== "subtree") refuse("scope", `${at}: create needs ids: 'subtree' (what it makes must hang under it)`, "");
  for (const c of sc.comps) { const n = sampleOf(c).split(":")[0]; const near = !registered(n) && !n.includes("/") ? nearMiss(n) : [];
    if (near.length) refuse("schema", `${at}.scope.comps: '${n}' isn't a component; did you mean '${near[0]}'?`, `a component of your own carries a namespace (e.g. 'example.org/${n}')`, { didYouMean: near });
    // PROTOCOL §4: a script may only ever write what the authority takes, so a bare name nobody registered is refused here,
    // at install, rather than at every activation
    if (!registered(n) && !n.includes("/")) refuse("schema", `${at}.scope.comps: '${n}' isn't a registered component; bare names belong to the registry (PROTOCOL §4)`, `a component of your own carries a namespace: 'example.org/${n}'`, { didYouMean: [`example.org/${n}`] }); }
  for (const id of scopeIds(s, op.id, sc.ids)) for (const c of sc.comps) { const need = lacks(w, st, installer, { op: "set", id, comp: sampleOf(c) }, new Set(s.entities[id] && !st.entities[id] ? [id] : []), { viaCap: true });
    if (need) refuse("rights", `${at}'s scope reaches ${id}.${c}, which needs ${needWords(need)}; ${said(installer)} holds ${Roles.roleWords(wcOf(st), role)}`, "a script can never do more than its installer could do directly: narrow the scope, or ask an owner to install or adopt it"); }
  const on = v.on ?? [];
  if (!Array.isArray(on) || on.some((e) => typeof e !== "string" || !(SCRIPT_EVENTS.includes(e) || (e.startsWith("changed:") && isComponent(e.slice(8))))))
    refuse("shape", `${at}.on lists ${SCRIPT_EVENTS.join(", ")} and changed:<comp>`, "timers come from every (they deliver tick, and wake after sleeping)");
  if (v.knobs !== undefined && utf8Len(jcs(v.knobs)) > 4096) refuse("too-big", `${at}.knobs is ${utf8Len(jcs(v.knobs))} bytes; at most 4 KiB`, "big data goes in a blob");
  const prev = st.entities[op.id]?.c[op.comp];
  if (v.always === true && prev?.always !== true && !Roles.isOwner(role)) refuse("rights", `${at}.always (run with nobody present) needs an owner`, "it costs the host while nobody benefits");
  if (prev === undefined || prev === REDACTED) { const n = allScripts(s).length;
    if (n > cfg.max) refuse("too-many", `this world would have ${n} scripts; it allows ${cfg.max}, ${limitWhose(st, cfg, "max")}`, tooManyFix(st, s, n, cfg.max)); }
}
function tooManyFix(st, s, n, max) {
  const was = new Set(allScripts(st).map((x) => `${x.id}|${x.name}`)), added = allScripts(s).filter((x) => !was.has(`${x.id}|${x.name}`)).length;
  const here = n - added, k = n - max, top = scriptCeiling().max, K = (x) => (x === 1 ? "one" : String(x)), ways = [];
  if (here >= k) ways.push(`remove ${K(k)} of the ${here} here first`);
  if (added >= k) ways.push(`add ${K(k)} fewer in this request (it adds ${added})`);
  if (!ways.length) ways.push(`take ${K(k)} away between the ${here} here and the ${added} this request adds`);
  const raise = max >= top ? null : n <= top ? `the world's owner may raise @world.script-settings.max to ${n} or more (up to ${top} on this server)`
    : `the world's owner may raise @world.script-settings.max to ${top}, this server's ceiling, and ${K(n - top)} must still go`;
  return raise ? `${ways.join(", or ")}, or ${raise}` : `${ways.join(", or ")}: this server allows a world ${top} at most`;
}
const rtKey = (id, name) => `${id}|${name}`;
const rtOf = (w, id, name) => ((w.presence.scripts ??= {})[rtKey(id, name)] ??= { console: [] });
const logRt = (w, rt, line) => { rt.console.push({ ts: Math.floor(w.now()), ...line }); if (rt.console.length > 20) rt.console.shift(); w.presenceDirty = true; };
function scriptDepth(w, seq) { let n = 0, e = w.entries[seq], guard = 0;
  while (isE(e) && isScriptActor(e.actor) && guard++ < 1000) { if (e.kind === "request" && e.verb === "script") n++; e = w.entries[e.cause]; } return n; }
function scriptWrites(w, id, key) {
  const out = []; let restored = false;
  for (const i of backward(w, id)) { const e = w.entries[i]; if (!isE(e) || e.kind !== "change") continue; const ops = opsQuiet(e); const fu = cascadeOf(e);
    for (let k = ops.length - 1; k >= 0; k--) { const o = ops[k]; if (o.id !== id) continue;
      if (o.op === "set" && o.comp === key) { if (fu.has(k)) restored = true; else { restored = false; out.push({ e, value: o.value }); } }
      else if (o.op === "delete" && fu.has(k) && restored && (o.comp === key || o.comp === undefined)) { restored = false; continue; }
      else if (o.op === "create" || (o.op === "delete" && (o.comp === key || o.comp === undefined))) return out; } }
  return out;
}
export const unpaused = (v) => { if (!v || typeof v !== "object" || Array.isArray(v)) return v; const { paused, ...rest } = v; return rest; };
const pauseOnly = (v, prev) => v !== undefined && prev !== undefined && jcs(unpaused(v)) === jcs(unpaused(prev));
function sponsorOf(w, id, key) {
  if (!creatorOf(w, id, key)) return null;
  const W = scriptWrites(w, id, key);
  for (let k = 0; k < W.length; k++) if (k === W.length - 1 || !pauseOnly(W[k].value, W[k + 1].value)) { const sp = entryBy(w, W[k].e).rights; return sp ? { sponsor: sp, sponsorAt: W[k].e.seq } : null; }
  return null;
}
function pausedBy(w, id, key) {
  const W = scriptWrites(w, id, key); let at = null;
  for (const x of W) { if (x.value?.paused !== true) break; at = x; }
  if (!at) return null; const c = w.entries[at.e.cause]; const by = isE(c) && c.kind === "request" ? c.actor : at.e.actor;
  return { by, at: at.e.seq, ts: at.e.ts };
}
function presentOf(w) { const out = new Map();
  for (const [id, b] of Object.entries(w.presence.bodies ?? {})) out.set(id, Array.isArray(b?.at) ? b.at : null);
  for (const p of w.present?.() ?? []) if (p && typeof p.id === "string" && !out.has(p.id)) out.set(p.id, Array.isArray(p.at) && p.at.length === 3 && p.at.every(Number.isFinite) ? p.at : null);
  return out; }
const scriptMemo = new WeakMap();
const scriptsOfEnt = new WeakMap();
function allScripts(st) { let out = scriptMemo.get(st); if (out) return out; out = []; const vol = VOLATILE.has(st.entities);
  for (const id of Object.keys(st.entities)) { const e = st.entities[id]; let mine = vol ? null : scriptsOfEnt.get(e);
    if (!mine || mine.id !== id) { mine = { id, list: [] }; for (const k of Object.keys(e.c)) { const v = e.c[k]; if (k.startsWith("script:") && v && typeof v === "object" && !Array.isArray(v) && v !== REDACTED) mine.list.push({ id, name: k.slice(7), v }); } if (!vol) scriptsOfEnt.set(e, mine); }
    for (const x of mine.list) out.push(x); }
  scriptMemo.set(st, out); return out; }
function budgetOf(w, st, now, id, key, sponsor, cfg) {
  let mine = 0, all = 0, bySp = 0;
  const sponsors = new Set(allScripts(st).map((x) => sponsorOf(w, x.id, `script:${x.name}`)?.sponsor).filter(Boolean));
  for (let i = w.entries.length - 1; i >= 0; i--) { const e = w.entries[i]; if (!isE(e)) continue; if (Number.isInteger(e.ts) && now - e.ts > 3600000) break;
    if (!isScriptActor(e.actor)) continue; all++;
    const a = e.kind === "request" ? e : w.entries[e.cause];
    if (isE(a) && a.kind === "request" && a.body?.sponsor === sponsor) bySp++;
    if (e.kind === "request" && e.actor === `script:${id}` && e.body?.script === key && now - e.ts <= 60000) mine++; }
  return { mine, all, bySponsor: bySp, sponsors: sponsors.size, share: Math.floor(cfg.budget / Math.max(1, sponsors.size)) };
}
// The authority's thread is shared by every world in this process, so script time is capped for the PROCESS, not only per
// world or sponsor: in any rolling second, activations may use at most DUTY.maxMs of it. Past that they're refused
// ("busy", never the script's failure). With the sandbox's per-activation deadline (wallMs + GRACE), no request, tick or
// chain of cascades can hold the thread longer than about DUTY.maxMs + one deadline (I2). Under EIDO_SANDBOX=inprocess
// (Windows' opt-in) nothing kills a native builtin, so that bound holds for bytecode only.
export const DUTY = { windowMs: 1000, maxMs: 500, worldShare: 0.6 };
/** A host sets the process's script duty (a big server may give scripts more of each second; a test that fires a thousand
 *  activations in a tight loop opens it wide). Returns the previous setting. */
export function setScriptDuty({ windowMs = DUTY.windowMs, maxMs = DUTY.maxMs, worldShare = DUTY.worldShare } = {}) { const was = { ...DUTY }; Object.assign(DUTY, { windowMs, maxMs, worldShare }); dutyLog.length = 0; return was; }
const dutyLog = [];
const dutyLeft = (wid) => { const t = performance.now(); while (dutyLog.length && t - dutyLog[0].at > DUTY.windowMs) dutyLog.shift();
  const all = dutyLog.reduce((n, d) => n + d.ms, 0), mine = dutyLog.reduce((n, d) => n + (d.w === wid ? d.ms : 0), 0);
  return Math.min(DUTY.maxMs - all, DUTY.maxMs * DUTY.worldShare - mine); };
const DRY = { n: 10, ms: 60000 };
function overCpu(w, now, id, key, sponsor, cfg) {
  const R = (w.presence.scriptRuns ?? []).filter((r) => now - r.ts < 60000); w.presence.scriptRuns = R;
  const runs = R.filter((r) => r.id === id && r.key === key).length; if (runs >= cfg.runs) return `${key} ran ${runs} times in the last minute; at most ${cfg.runs}, this server's limit (its operator sets it, not the world's owner)`;
  const ms = R.filter((r) => r.sponsor === sponsor).reduce((t, r) => t + r.ms, 0); if (ms >= cfg.cpu) return `${said(sponsor)}'s scripts used ${ms} ms of the authority's time in the last minute; at most ${cfg.cpu}, ${limitWhose(w.state(), cfg, "cpu")}`;
  const all = R.reduce((t, r) => t + r.ms, 0); if (all >= cfg.cpu * 3) return `this world's scripts used ${all} ms of the authority's time in the last minute; at most ${cfg.cpu * 3}`;
  return null;
}
export { DRY, allScripts, budgetOf, dutyLeft, dutyLog, installCheck, limitWhose, logRt, overCpu, particlesCheck, pauseOnly, pausedBy, presentOf, rtKey, rtOf, sampleOf, scopeIds, scriptDepth, scriptMemo, scriptRights, scriptsCfg, sponsorOf, uploadEffect };
