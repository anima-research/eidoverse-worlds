import { grabOf, describeGrab } from "../../grab.js";
import { verbHelp, VERBSPEC, REMOVED_VERBS } from "../verb-spec.js";
import { graphemes } from "../../text.js";
import { saysOf } from "../../says.js";
import { readOut } from "../../a11y.js";
import { enginePoses } from "../sim-layer.js";
import { r3 } from "../round.js";
import { CTX, UP } from "./ctx.js";
import { refuse, said } from "./refuse.js";
import { isRetiredRefusal } from "../refusal.js";
import { NO_CATALOGUE, modelOf } from "./catalogue.js";
import { readback, isE, lockedC, versionOf } from "./storage.js";
import { tileSaid } from "../../terrain-shape.js";
import { qrot, worldT } from "./math.js";
import { kidsMap, objectAabb, objectSurfaces, seenAround } from "./spatial.js";
import { modelWord } from "../../eido.js";
import { objectIn, objectName, drawnModel } from "../objects.js";
import { isSocketC, socketsOf, socketRole } from "./sockets.js";
import { backward, creatorOf, effective, lockStrength, madeBy, roleOf } from "./rights.js";
import { shieldOf } from "./body-consent.js";
import { actionsOf, offersFor, pivotOf } from "./use.js";
import { BLUEPRINTS } from "./blueprints.js";
import { baseKinds, entryFor, hasLevel, kindFor, levelFor, perceivable } from "../perceive.js";
import { mayRead } from "../../play.js";
import { describeLever, readLeverValue } from "../../lever.js";
const danglingRefs = (...a) => UP.danglingRefs(...a);
const guess = (...a) => UP.guess(...a);
const guessEntity = (...a) => UP.guessEntity(...a);
const historyDiff = (...a) => UP.historyDiff(...a);
const lastTouch = (...a) => UP.lastTouch(...a);
const opsTouching = (...a) => UP.opsTouching(...a);
const touchedOf = (...a) => UP.touchedOf(...a);
const warnings = (...a) => UP.warnings(...a);

/** The refusal for what only those who inspect may read, to a reader who can see the thing. */
const inspection = (id, what) => ({ ok: false, refused: { code: "rights", reason: `${what} is how a thing was made, which takes the inspect permission`, fix: `${id ? `look shows what anyone can see of ${id}; ` : ""}an owner can give inspect to a role` } });
const LOOK_MAX = 500;   // things one look describes: each describe is unmetered work on the shared thread
const nameIn = (st, id) => objectName(id, (k) => st.entities[k]?.c, (k) => kidsMap(st).get(k), (m) => modelOf(m)?.label ?? null);
const assetIn = (st, id) => { const m = drawnModel(id, (k) => st.entities[k]?.c, (k) => kidsMap(st).get(k)), lbl = m ? (modelOf(m)?.label ?? null) : null;
  if (!m) return null; const w = modelWord(m, () => lbl); return w && w !== "thing" ? w : null; };
const surfaceSize = (s) => (s.rect ? { size: [r3(2 * s.rect.hx), r3(2 * s.rect.hz)], xAxis: s.rect.u.map(r3) } : { size: [r3(s.max[0] - s.min[0]), r3(s.max[1] - s.min[1])] });
/** One thing as look and inspect tell it. `st` is the fold as the reader may know it (spatial.js seenAround: for a
 *  reader without inspect, no hidden thing, no inspection component, no reference to what they can't perceive); `real` is
 *  the fold itself, read only for whether the reader may do something (who may use what). */
function describe(st, id, live = {}, holds = {}, { full = false, w = null, actor = null, real = st, canInspect = false } = {}) {
  const e = st.entities[id]; const t = worldT(st, id); const g = grabOf(e.c); const name = nameIn(st, id); const asset = canInspect ? assetIn(st, id) : null;
  const ax = readOut(e.c, { name, heldBy: holds[id] ? said(holds[id].by) : null, sockets: socketsOf(st, id) });
  const state = [...ax.state];
  if (e.c.lever && typeof e.c.lever === "object") {
    state.push(describeLever(e.c.lever, readLeverValue(real, w?.play, id)));
  }
  const desc = ax.description == null ? null : full || graphemes(ax.description) <= 200 ? ax.description : `${[...ax.description].slice(0, 200).join("")}…${st === real ? " (inspect for all)" : ""}`;
  const acts = actionsOf(st, id);
  return { id, name, ...(asset ? { asset } : {}), ...(desc ? { description: desc } : {}), ...(ax.can.length ? { can: ax.can } : {}), ...(state.length ? { state } : {}), at: t.pos.map((n) => Math.round(n * 100) / 100),
    ...(live[id] && !live[id].resting ? { moving: live[id] } : {}),
    ...(live[id]?.resting ? { at: live[id].pos.map((n) => Math.round(n * 100) / 100), atRest: "where it came to rest; not yet on the record" } : {}), ...(holds[id] ? { heldBy: holds[id].by, heldAt: holds[id].pose.pos.map((n) => Math.round(n * 100) / 100), ...(holds[id].hand ? { heldIn: holds[id].hand } : {}) } : {}),
    ...(g ? { grab: describeGrab(g, typeof name === "string" ? name : id) } : {}),
    ...(acts.length ? { actions: acts } : {}), ...socketsLine(st, id), ...(e.c.parent ? { in: e.c.parent.to } : {}), ...(lockedC(e.c) ? { lock: w ? { rank: lockStrength(w, real, id) } : true } : {}), ...(e.c.openable && typeof e.c.openable === "object" ? { openable: e.c.openable } : {}),
    ...sayOf(st, e.c), ...whyNot(real, id, actor, acts) };
}
/** What a reader can't do with a thing, and why (only builders, or it's locked): what trying would tell them, for the
 *  actions they are told it offers. */
const whyNot = (real, id, actor, acts) => { if (!actor) return {}; const n = offersFor(real, id, actor).notForYou?.filter((x) => acts.includes(x.action));
  return n?.length ? { notForYou: n } : {}; };
const socketsLine = (st, id) => { const socks = socketsOf(st, id).filter((x) => x.id); return socks.length ? { sockets: socks.map((x) => ({ id: x.id, name: x.name, as: socketRole(st.entities[x.id].c) })) } : {}; };
const sayOf = (st, c) => { const lines = saysOf(c, { nameOf: (x) => (st.entities[x] ? nameIn(st, x) : said(x)), now: CTX.mintW?.now?.() ?? null });
  return lines.length ? { says: lines } : {}; };

const READ_VERBS = {
  help(w, actor, a) {
    if (a?.verb && Object.hasOwn(REMOVED_VERBS, a.verb)) return { ok: false, refused: { code: "no-detail", reason: `'${a.verb}' was removed: ${REMOVED_VERBS[a.verb].why}`, fix: REMOVED_VERBS[a.verb].fix } };
    if (a?.verb) return verbHelp(a.verb) ? { ok: true, ...verbHelp(a.verb) } : { ok: false, refused: { code: "no-detail", reason: `no detailed help for '${a.verb}' yet`, fix: `detailed: ${Object.keys(VERBSPEC).join(", ")}` } };
    const st = w.exists ? w.state() : null; const role = st ? roleOf(st, actor) : null; const eff = st ? effective(st, actor) : null;
    return { ok: true, world: st?.entities?.["@world"]?.c.about, you: { id: actor, role, ...(eff ? { rank: eff.rank, permissions: eff.permissions } : {}) },
      verbs: { read: ["look", "inspect {id}", "measure {id}", "find {kind: 'model'|'blueprint', query?}", "lint {id?}", "history {id?, limit?, before?, after?, verbs?}", "schema {component?}"],
        world: ["create-world {title, text?} — found this world if it doesn't exist (you become its owner)"],
        write: ["create {model?, components?, id?: '$name'} | {from: <blueprint hash | a thing to duplicate>, at?} — the authority mints ids; a '$name' placeholder names the new thing within one request (the reply's ids map it)", "set {id, component, value, merge?}", "delete {id} | {id, component}",
          "place {id, on|beside|hang|against|near|at, facing?, height?, along?, level?, offset?, side?, gap?, attach?}", "turn {id, axis, deg, space?: object|parent|world, about?: pivot|origin}", "batch {requests: [{verb, args}…], label?}", "use {id, action?, args?}", "say {text, to?}",
          "undo {label?|act?}: a bare undo takes back your latest change (a redo first); the reply names what it undid", "publish {from, name}", "update {copy, to, resolve?}", "sculpt {brush, radius, path?, strength?, height?}: the ground", "sky {…} / weather {…}", "caption {id, session, n, t0, t1, text}: a line of a screen's captions, if its captioners name you", "force {at, radius?, power?}: a blast", "var {id, name, value} / constraint-switch {id, constraint, active} / item-save {id} / item-place {item, at?}", "pull {id, delta?|value?, phase?} / note {id, note?, on?} / ui-act {id, control, value?}"],
        people: ["warn {who, reason}", "mute {who, minutes, channels?: ['voice','chat'], reason?} / unmute {who}", "kick {who, reason?} (out now; they may come straight back: a ban keeps someone out)", "ban {who, days?, reason?} (leave days out for until lifted) / unban {who}",
          "modlog {who?, before?, limit?}", "bans {}", "who may: your permissions (you.permissions); act only on ranks below yours"],
        scripts: ["upload {text} → src (JavaScript; docs/guide/SCRIPTS.md)", "set {id, component: 'script:<name>', value: {src, scope, on, every?, knobs?}}", "scripts {id?} — what runs here and why not", "scripts {id, script, test: {on: 'use'}} — a dry run", "adopt {id, script, base?} — become a dormant script's sponsor"],
        body: ["move {to: [x, y, z]}", "grab {id, hand?, grip?}", "put {id, pos? | to, socket?}", "throw {id, v: [x, y, z], pos?}", "drop {id, pos?, hand?}", "use {id} while holding it: its grabbable.use (args {phase: 'up'} for the release)", "punt {id, power? | v?}", "vacate {socket?}", "drive {id, pos, q}", "consent {move?, touch?, space?, allow|block|unlist?, clear?}: who may move, touch or pose your body (bare: how it stands)", "body {to, kind, spec?} / reach {who, point}: act on someone's body, if their consent allows", "inbox: what was done to yours", "leave", "wait"],
        physics: "the world runs physics when @world has a physics-engine component: set {id: '@world', component: 'physics-engine', value: {engine: 'eidosim@1.0.0'}} (owner). A thing can be picked up when it has a grabbable component (schema {component: 'grabbable'}: who may, grips, where it goes when let go, use while held), or physics {kind: 'dynamic', who?}. Grabbable makes it carryable; physics makes it fall", every_write: "may add dry: true to preview (not say, nor the body and people verbs: move, grab, put, throw, drop, punt, drive, warn, mute, kick, ban), expect: [{id, component, value?}] to be refused (code changed) if any of those isn't what you started from, and throughLock: true to act through a lock you may remove (§7: a lock stops accidents and binds everyone, its locker included)", details: "help {verb: 'place'} (or create, set, delete, use, grab, put, throw, punt) shows every argument with its type and an example" },
      world: st?.entities?.["@world"]?.c.about ?? { name: w.name } };
  },
  look(w, actor, a) {
    let st = w.state();
    const lim = Math.max(1, Math.min(LOOK_MAX, Math.floor(a.limit ?? 40)));
    const live = enginePoses(w.sim());
    // the tree is walked on the fold (its index is shared); a reader without inspect never reaches what they can't perceive,
    // and what is told is read from the projection of the things told (perceive.js)
    const real = st, eff = CTX.seen ? effective(real, actor) : { can: { inspect: true, build: true } };
    const ids = Object.keys(st.entities).filter((k) => k !== "@world" && !st.entities[k].c.parent);
    const kids = kidsMap(st); const order = []; const tree = (id, d, n = 0) => { if (n > 64 || levelFor(real, eff, id, actor) === "none") return; const fold = isSocketC(st.entities[id]?.c) || objectIn(st, id) !== id; if (!fold) order.push([id, d]); for (const k of kids.get(id) ?? []) tree(k, fold ? d : d + 1, n + 1); };
    ids.forEach((id) => tree(id, 0));
    const told = order.slice(0, lim); st = seenAround(real, told.map(([id]) => id));
    const all2 = told.map(([id, d]) => { const level = levelFor(real, eff, id, actor);
      return { ...describe(st, id, live, w.presence.holds, { w, actor, real, canInspect: hasLevel(level, "inspect") }), depth: d, level }; }); const total = order.length;
    const P = w.presence; const bodies = Object.entries(P.bodies).map(([id, b]) => ({ id, at: b.at,
      ...(id === actor ? { shield: shieldOf(P, id) } : {}),
      ...(b.poseBy && (id === actor || b.poseBy === actor) ? { posedBy: b.poseBy } : {}), ...(b.draggedBy && (id === actor || b.draggedBy === actor) ? { draggedBy: b.draggedBy } : {}),
      touchedBy: Object.entries(P.reaches ?? {}).filter(([k, r]) => r.to === id && (id === actor || k === actor)).map(([k]) => k) }));
    return { ok: true, things: all2, ...(total > lim ? { truncated: true, total } : {}), bodies };
  },
  inspect(w, actor, a) {
    const st = w.state(); const e = st.entities[a.id];
    if (!e) return { ok: false, refused: { code: "not-found", reason: `no '${a.id}'`, didYouMean: guessEntity(String(a.id), st) } };
    const lvl = CTX.seen ? levelFor(st, effective(st, actor), a.id, actor) : "edit";
    if (!hasLevel(lvl, "inspect")) return inspection(a.id, "inspect");
    const piv = e.c.motion?.type === "pendulum" ? pivotOf(st, a.id) : undefined;
    const keys = Object.keys(e.c).filter((k) => !k.startsWith("terrain-tile:")), said = Object.fromEntries(Object.entries(e.c).map(([k, v]) => [k, tileSaid(k, v)]));
    const playMap = {};
    if (w.play) {
      const viewerAnon = CTX.isAnon(actor);
      for (const entry of w.play.entriesForEntity(a.id)) {
        if (!mayRead(entry, actor, st, viewerAnon)) continue;
        const k = entry.actor ? `${entry.addr}@${entry.actor}` : entry.addr;
        playMap[k] = entry.value;
      }
    }
    return { ok: true, ...describe(st, a.id, enginePoses(w.sim()), w.presence.holds, { full: true, w, canInspect: true }), born: e.born, components: said, ...(Object.keys(playMap).length ? { play: playMap } : {}), versions: Object.fromEntries(keys.map((k) => [k, versionOf(w, lastTouch(w, a.id, k)?.seq)])), touched: touchedOf(w, a.id, keys), world: worldT(st, a.id),
      derived: { madeBy: madeBy(w, a.id), ...(piv !== undefined ? { pivot: piv } : {}), ...(modelOf(e.c.model)?.credits ? { asset: modelOf(e.c.model).credits } : {}) },
      children: Object.keys(st.entities).filter((k) => st.entities[k].c.parent?.to === a.id), ...offersFor(st, a.id, actor), yourRole: roleOf(st, actor) };
  },
  measure(w, actor, a) {
    const st = seenAround(w.state(), [a.id]);   // a reader without inspect measures what they perceive of it
    const b = objectAabb(st, a.id); if (!b) return { ok: false, refused: { code: "no-model", reason: `${a.id} has no model or mesh to measure` } };
    const t = worldT(st, a.id);
    return { ok: true, id: a.id, bounds: { min: b.min.map(r3), max: b.max.map(r3) }, size: b.max.map((v, i) => r3(v - b.min[i])),
      front: qrot(t.q, [0, 0, 1]).map(r3), surfaces: objectSurfaces(st, a.id).map((s) => ({ level: s.level, y: r3(s.y), ...surfaceSize(s) })) };
  },
  find(w, actor, a) {
    const q = (a.query ?? "").toLowerCase();
    if (a.kind === "blueprint") { const st = w.state(), lib = st.entities["@world"]?.c ?? {}; const all = !CTX.seen;
      // a world's blueprints can carry a whole puzzle (its triggers and scripts): inspection
      return { ok: true, blueprints: Object.entries(lib).filter(([k]) => k.startsWith(BLUEPRINTS)).map(([k, v]) => ({ hash: `sha256:${k.slice(BLUEPRINTS.length)}`, ...v, by: creatorOf(w, "@world", k)?.rights ?? null })).filter((b) => all && String(b.name ?? "").toLowerCase().includes(q)) }; }
    return { ok: true, models: CTX.cat.list(q).slice(0, 50).map(([k, m]) => ({ model: k, ...(m.size ? { size: m.size } : { size: null, note: "not measured here" }), about: m.label, surfaces: (m.surfaces ?? []).map((s) => s.y) })) };
  },
  lint(w, actor, a) { const st = w.state();
    // overlaps, floating things and dangling refs reveal hidden structure: inspection
    if (CTX.seen) return inspection(a.id, "lint");
    const ids = a.id ? [a.id] : Object.keys(st.entities);
    return { ok: true, warnings: [...warnings(st, ids, true), ...danglingRefs(st, ids)] }; },
  history(w, actor, a) {
    if (a.id != null) {
      if (a.verbs !== undefined || a.after !== undefined) refuse("shape", "one thing's history pages back with before only", "leave id out to filter the whole log by verbs, or page it with after");
      const id = String(a.id);
      if (CTX.seen) return inspection(id, "a thing's history");
      const lim = Math.max(1, Math.min(50, a.limit ?? 5)); const before = a.before ?? Infinity; const out = [];
      let next = null;
      for (const i of backward(w, id)) { if (i >= before) continue; const e = w.entries[i]; if (!isE(e) || e.kind !== "change") continue;
        const ops = opsTouching(e, id); if (!ops.length) continue;
        if (out.length === lim) { next = out.at(-1).seq; break; }
        const act = Number.isInteger(e.cause) ? w.entries[e.cause] : null;
        out.push({ seq: i, by: e.actor, who: said(e.actor), ts: e.ts, verb: (isE(act) && act.kind === "request" ? (act.verb === "imported" && typeof act.body?.verb === "string" ? act.body.verb : act.verb) : null) ?? ops[0].op,
          changed: [...new Set(ops.map((o) => o.op === "create" ? "(created)" : o.op === "delete" && o.comp === undefined ? "(deleted)" : o.comp))],
          ...(() => { const d = historyDiff(w, id, i, ops); return d ? { diff: d } : {}; })(),
          ...(isE(act) && readback(w, e.cause)?.undoes !== undefined ? { undoes: readback(w, e.cause).undoes } : {}), ...(Number.isInteger(e.cause) ? { act: e.cause } : {}) }); }
      return { ok: true, id, entries: out, ...(next !== null ? { next, more: "send the same with before: next for older" } : {}) };
    }
    if (a.verbs !== undefined && !(Array.isArray(a.verbs) && a.verbs.length <= 32 && a.verbs.every((v) => typeof v === "string"))) refuse("shape", "verbs is a list of verb names (at most 32)", "e.g. history {verbs: ['set', 'use']} — an imported entry matches its original verb too ('comp', 'mount')");
    if (a.before !== undefined && a.after !== undefined) refuse("shape", "page one way: before or after, not both", "before: older than that seq (the reply's next); after: newer than it");
    const head = Math.max(0, w.entries.length - 1);
    if (typeof a.after === "number" && Number.isFinite(a.after) && a.after > head) {
      refuse("bounds", `after (${a.after}) is past this world's log head (#${head}) — stale cursor or pre-#571 ×1000 seq (say seqs are raw log seqs since #571)`, `omit after/before for the latest page, or pass raw log seqs ≤ ${head}`);
    }
    if (typeof a.before === "number" && Number.isFinite(a.before) && a.before > head + 1) {
      refuse("bounds", `before (${a.before}) is past this world's log head (#${head}) — stale cursor or pre-#571 ×1000 seq (say seqs are raw log seqs since #571)`, `omit before/after for the latest page, or pass raw log seqs ≤ ${head + 1}`);
    }
    const lim = Math.max(1, Math.min(200, a.limit ?? 12)); const vs = a.verbs?.length ? new Set(a.verbs) : null;
    const floor = typeof w.sayFloor === "function" ? w.sayFloor(actor) : null;
    // without inspect: your own acts (and what they changed) and the says you could hear, each through the wire's own
    // filter (perceive.js entryFor, as things are seen now); an entry with nothing left for you isn't listed
    const all = !CTX.seen, base = all ? null : baseKinds(w.state()), kind = (id) => kindFor(base, id);
    const shown = (e) => (all || !isE(e) ? e : entryFor(e, actor, kind, kind, w.state()));
    const told = (e) => !(isE(e) && e.kind === "change" && e.op === "batch" && !e.body?.ops?.length);
    const yours = (e) => all || !isE(e) || e.kind === "say" || e.actor === actor || (e.kind === "change" && Number.isInteger(e.cause) && w.entries[e.cause]?.actor === actor);
    const match0 = (e) => !vs || !isE(e) ? !vs : vs.has(e.verb) || vs.has(e.kind) || (e.verb === "imported" && vs.has(e.body?.verb));
    const match = (e, seq) => yours(e) && match0(e) && !isRetiredRefusal(e) && !(isE(e) && e.kind === "say" && floor !== null && (!(seq > floor) || (typeof w.sayAudible === "function" && !w.sayAudible(actor, seq))));
    const row = (e, seq) => isE(e) ? { seq, actor: e.actor, ts: e.ts, kind: e.kind, verb: e.verb, ...(e.cause !== undefined ? { cause: e.cause } : {}), body: e.kind === "request" || e.kind === "say" ? e.body : JSON.stringify(e.body).slice(0, 160) } : { seq, malformed: e.code };
    const out = []; let more = false;
    if (a.after !== undefined) { for (let i = Math.max(0, a.after + 1); i < w.entries.length; i++) { if (!match(w.entries[i], i)) continue; const f = shown(w.entries[i]); if (!told(f)) continue; if (out.length === lim) { more = true; break; } out.push(row(f, i)); } }
    else { for (let i = Math.min(w.entries.length, a.before ?? Infinity) - 1; i >= 0; i--) { if (!match(w.entries[i], i)) continue; const f = shown(w.entries[i]); if (!told(f)) continue; if (out.length === lim) { more = true; break; } out.push(row(f, i)); } out.reverse(); }
    const floored = floor !== null && (!vs || vs.has("say"));
    return { ok: true, entries: out, ...(floored ? { floored: true } : {}), ...(more ? a.after !== undefined ? { next: out.at(-1).seq, more: "send after: next for newer" } : { next: out[0].seq, more: "send before: next for older" } : {}) }; },
};
export { READ_VERBS };
