import { cowState, applyCow, DIALECT, VERSION, emptyState, keyOk, utf8Len } from "../fold.js";
import { checkRequires, KNOWN_FEATURES, NEW_WORLD_FEATURES, OBJECT_ROOTS } from "../features.js";
import { NEWER_ENGINE } from "../hello.js";
import { valueCheck } from "./checks.js";
import { COMPONENTS, STATUSES, defOf } from "../component-spec.js";
import { normalizeCaptionArgs, captionRefusal, foldCaption } from "../../captions.js";
import { effectFor, ESSENTIAL_NAMES } from "../../particle-effects.js";
import { CTX, UP } from "./ctx.js";
import { BATCH_OPS, validate } from "../verb-spec.js";
import { Refusal, refuse, said } from "./refuse.js";
import { VOLATILE, createOps, delOp, nonce16, setOp } from "./storage.js";
import { stored } from "./storage.js"; // separate from line 11 so scale-check's mutant anchor on line 11 stays verbatim
import { SPATIAL, clockCheck, spend } from "./spatial.js";
import { muteOf } from "./rights.js";
import { admits, may, roleOf, youHold } from "./rights.js";
import { lacks } from "./gate.js";
import { isIdentity } from "../fold.js";
import { mayRead } from "../../play.js";
import { resolveVar, validateVarValue, varsInScope } from "../../vars.js";
import { computeConstraintSwitchOffset, evalConstraints } from "../../constraint.js";
import { buildItemPlace, saveItem } from "../../item-bundle.js";
import { worldT, qrot } from "./math.js";
import { offChain } from "../sim-layer.js";
import { r3 } from "../round.js";
import { dist, gripPoint } from "./physics.js";
import { matchesWho } from "../../tags.js";
import { getTrustedTagsFor } from "../../rules.js";
import { leverConfig, quantizeLeverValue, stepLeverNext, readLeverValue, allowLeverChangedEvent } from "../../lever.js";
import { instrumentConfig, snapNoteToScale, checkNoteRate, trackNoteOn, trackNoteOff } from "../../instrument.js";
import { findUiNode, DEFAULT_UI_MAX_RANGE } from "../../ui-canvas.js";
import { buildPublish, buildUpdate } from "./blueprints.js";
import { buildSculpt, buildSky, buildUndo, buildWeather } from "./undo.js";
import { scriptCeiling, scriptDefaults, scriptMemo } from "./scripts.js";
import { CAPACITY, CAPACITY_CEILING } from "./capacity.js";
import { SAY_MAX, admit, rateCheck, spokenOf } from "./gate.js";
import { isValidLang } from "../replica.js";
import { rigOf } from "../../default-lighting.js";
import { NEW_WORLD_SPEECH } from "../../speech.js";
import { requestOf, buildCreate, buildDelete, buildPlace, buildSet, buildTurn, changeEntry, commit } from "./writes.js";

const FOUNDING_VERBS = {
  "create-world"(w, actor, a) {
    if (w.exists) refuse("exists", `world '${w.name}' exists`, "you're in it already: look shows what's here; help shows your role");
    const template = a.template ?? "empty";
    if (template !== "empty" && template !== "outdoor")
      refuse("shape", `'template' should be one of empty | outdoor, got ${JSON.stringify(a.template)}`, "leave template out for 'empty', or pass 'outdoor'");
    if (a.dry) return { ok: true, dry: true, would: { found: w.name, you: "owner", title: a.title ?? w.name, ...(a.template !== undefined ? { template } : {}) } };
    // a fork or a reset names the world it came from, so its shape is checked. A FORK names its parent with the seq it was
    // copied at ({world, seq, head}): that's genesis.parent, part of the new world's id, the merge base a later merge folds
    // from (PROTOCOL §13). A reset names its predecessor without a seq: provenance in the founding act only (no merge base)
    if (a.from !== undefined) { const f = a.from, hex = (x) => typeof x === "string" && /^[0-9a-f]{64}$/.test(x);
      if (!f || typeof f !== "object" || !(typeof f.world === "string" && /^sha256:[0-9a-f]{64}$/.test(f.world)) || !hex(f.head) || (f.name !== undefined && typeof f.name !== "string") || (f.seq !== undefined && !(Number.isInteger(f.seq) && f.seq >= 0)) || Object.keys(f).some((k) => !["world", "head", "name", "seq"].includes(k)))
        refuse("shape", "create-world {from} names the world it came from: {world: sha256:<64 hex>, head: <64 hex>, seq? (a fork: the seq it was copied at), name?}", ""); }
    // genesis seeds no state (§13): it names the governance keys. The founding act then writes @world, once.
    // {dialect, v, nonce (16 random bytes), owners: tiers of keys, sequencer}. Tier 0 is the founder's OWN key when
    // they bring one (ownerKey: made on their machine; this server never holds its private half); the operator's custody
    // key is tier 1. Without one tier 0 stays empty, and under §13's add-key rule (GOV-5) it can never be filled later:
    // the operator is then the world's top governance key. rewindWindow is left at its default (1000 change entries).
    if (a.ownerKey !== undefined && !keyOk(a.ownerKey)) refuse("shape", "ownerKey is your own governance key: ed25519:<base64url of 32 bytes> (PROTOCOL §13)", "make one on your own machine (openssl genpkey -algorithm ed25519; PROTOCOL §13, \"Whose key is tier 0\"); or leave ownerKey out");
    const requires = a.requires ?? NEW_WORLD_FEATURES;   // absent: what a new world declares here (features.js); [] declares none
    { const r = checkRequires(requires); if (r) refuse("shape", `requires: ${r.detail}`, "requires is a sorted list of namespace:name@major ids");
      const u = requires.filter((id) => !KNOWN_FEATURES.has(id)); if (u.length) refuse("unsupported-feature", `${NEWER_ENGINE}\n(this server doesn't implement ${u.join(", ")}, so it couldn't read a world requiring it)`, "leave it out, or found the world on a server that implements it"); }
    const cu = w.custody(); if (!cu) throw new Error("authority bug: founding needs io.custody (the sequencer and founder keys, §13)");
    if (a.ownerKey !== undefined && (a.ownerKey === cu.operator() || a.ownerKey === cu.sequencer())) refuse("shape", "ownerKey must be your own key, not this server's", "");
    const rig = rigOf();
    const ops = [setOp("@world", "about", { name: a.title ?? w.name, text: a.text ?? "" }), setOp("@world", "bounds", { min: [-1024, -50, -1024], max: [1024, 1024, 1024] }),
      setOp("@world", `roles:${actor}`, { role: "owner" }),
      setOp("@world", "default-role", { role: "builder" }),
      setOp("@world", "role-defs", { moderator: { can: { readChat: true } } }),
      setOp("@world", "speech", { ...NEW_WORLD_SPEECH }),
      // a new world's tone curve is Neutral (absent stays ACES for every world before it). "empty" (default) gets tiled ground
      // and a directional light thing + ambient colour (shared/default-lighting.js). "outdoor" replaces ground with flat terrain
      // at y=0, adds a 10:00 sky (rate 0), and omits key-light + dark-construct ambient so the sky's sun illuminates directly.
      // A fork copies its parent's state instead.
      ...(a.from?.seq === undefined ? (template === "outdoor"
        ? [setOp("@world", "environment", { tonemapMode: "neutral" }), setOp("@world", "terrain", { size: 120, amplitude: 0, seed: 1, layers: [{ color: 0x769454 }] }), setOp("@world", "sky", { hours: 10, rate: 0 })]
        : [setOp("@world", "environment", { tonemapMode: "neutral", ...rig.environment }), setOp("@world", "ground", { style: "tiles" }),
          ...createOps(rig.id, { ...rig.components, ...(requires.includes(OBJECT_ROOTS) ? { "object-root": {} } : {}) })]) : [])];
    for (const op of ops) if (op.op === "set") valueCheck(emptyState(), op, { now: w.now() });
    w.append({ kind: "genesis", actor: "system", body: { dialect: DIALECT, v: VERSION, nonce: nonce16(w), owners: [a.ownerKey ? [a.ownerKey] : [], [cu.operator()]], sequencer: cu.sequencer(),
      ...(a.from?.seq !== undefined ? { parent: { world: a.from.world, seq: a.from.seq, head: a.from.head } } : {}),
      ...(requires.length ? { requires: [...requires] } : {}), ...(w.provenance?.() ? { provenance: w.provenance() } : {}) } });
    const plan = admit(w, w.state(), { actor, cap: { kind: "founding", ids: ops.map((o) => o.id), comps: ops.map((o) => o.comp) } }, ops);
    changeEntry(w, plan, w.append(requestOf(w, actor, "create-world", a)));
    return { ok: true, world: w.name, you: "owner", ...(a.ownerKey ? {} : { governance: "tier 0 is empty: this server's operator key is the world's top governance key (PROTOCOL §13). Founding with ownerKey (your own ed25519 key) puts you there instead; tier 0 can't be filled later" }) };
  },
};
const SCHEMA_VERBS = {
  schema(w, actor, a) { const one = a.component ? defOf(String(a.component)) : undefined;
    if (a.component && !one) refuse("not-found", `no component called '${a.component}'`, "schema {} lists every component", { didYouMean: UP.guess(String(a.component), Object.keys(COMPONENTS)) });
    return { ok: true, components: a.component ? { [a.component]: one } : COMPONENTS, statuses: STATUSES,
    server: { defaults: { capacity: { ...CAPACITY }, "script-settings": scriptDefaults() }, ceilings: { capacity: { ...CAPACITY_CEILING }, "script-settings": scriptCeiling() } },
    ...(a.component === "particles" ? { effects: Object.fromEntries(ESSENTIAL_NAMES.map((k) => { const d = effectFor(k); return [k, { reads: d.reads, params: Object.fromEntries(Object.entries(d.params ?? {}).map(([n, p]) => [n, { type: p.type, ...(p.min !== undefined ? { min: p.min } : {}), ...(p.max !== undefined ? { max: p.max } : {}), ...(p.values ? { values: p.values } : {}), ...(p.help ? { help: p.help } : {}) }])) }]; })) } : {}) }; },
};
const WRITE_VERBS = {
  create: (w, actor, a) => commit(w, actor, "create", a, (ctx) => buildCreate(ctx, a)),
  set: (w, actor, a) => commit(w, actor, "set", a, (ctx) => buildSet(ctx, a)),
  delete: (w, actor, a) => commit(w, actor, "delete", a, (ctx) => buildDelete(ctx, a)),
  place: (w, actor, a) => commit(w, actor, "place", a, (ctx) => buildPlace(ctx, a)),
  turn: (w, actor, a) => commit(w, actor, "turn", a, (ctx) => buildTurn(ctx, a)),
  publish: (w, actor, a) => commit(w, actor, "publish", a, (ctx) => buildPublish(ctx, a, w)),
  update: (w, actor, a) => commit(w, actor, "update", a, (ctx) => stored(buildUpdate(ctx, a, w))),
  "item-place": (w, actor, a) => commit(w, actor, "item-place", a, (ctx) => buildItemPlace(ctx, a, w)),
  "constraint-switch": (w, actor, a) => commit(w, actor, "constraint-switch", a, (ctx) => {
    const st = ctx.st;
    const e = st.entities[a.id];
    if (!e) refuse("not-found", `no thing called '${a.id}'`, "look lists what's here", { didYouMean: UP.guessEntity(String(a.id), st) });
    const comp = `constraint:${a.key}`;
    const def = e.c[comp];
    if (!def || typeof def !== "object") refuse("not-found", `${a.id} has no ${comp}`, "check the constraint key");
    if ((def.type ?? "follow") !== "follow" || !Array.isArray(def.follow) || !def.follow.length) {
      refuse("doesnt-apply", `${a.id}.${comp} is not a follow constraint`, "constraint-switch only applies to follow constraints");
    }
    if (!Number.isInteger(a.to) || a.to < 0 || a.to >= def.follow.length) {
      refuse("bounds", `to (${a.to}) must be an index 0..${def.follow.length - 1}`, `pick an index in ${a.id}.${comp}.follow`);
    }
    const resolveTarget = (spec) => {
      if (typeof spec === "string" && st.entities[spec]) {
        const wt = worldT(st, spec);
        return { pos: wt.pos, q: wt.q };
      }
      const personId = typeof spec === "object" && spec ? spec.person : (typeof spec === "string" && /^u-/.test(spec) ? spec : null);
      if (personId && w.presence?.bodies?.[personId]?.at) {
        return { pos: w.presence.bodies[personId].at.slice(), q: [0, 0, 0, 1] };
      }
      return null;
    };
    const curPose = evalConstraints(st, a.id, resolveTarget);
    const dstEntry = def.follow[a.to];
    const dstPose = resolveTarget(dstEntry.to);
    const nextFollow = def.follow.map((item, idx) => {
      const next = { ...item, weight: idx === a.to ? 1 : 0 };
      if (idx === a.to && dstPose) {
        next.offset = computeConstraintSwitchOffset(curPose, dstPose);
      }
      return next;
    });
    const nextDef = { ...def, follow: nextFollow };
    ctx.refs.add(a.id);
    return [setOp(a.id, comp, nextDef)];
  }),
};
const SAY_VERBS = {
  say(w, actor, a) { if (!a.text) refuse("shape", "say needs text", "");
    { const m = muteOf(w, actor, "chat"); if (m)
      refuse("muted", `you're muted in this world's chat${m.until !== undefined ? ` until ${new Date(m.until).toISOString()}` : ""}${m.reason ? ` (${m.reason})` : ""}`, "it ends on its own; the moderator who muted you can lift it sooner", { until: m.until ?? null }); }
    if (typeof a.text !== "string" || a.text.length > SAY_MAX) refuse("too-big", `a say is at most ${SAY_MAX} characters (this one is ${String(a.text).length})`, "split it, or put a long text in a blob");
    if (a.to !== undefined && (typeof a.to !== "string" || a.to.length > 64)) refuse("shape", "say.to names one person: a string of at most 64 characters", "say {text, to: '<identity>'}");
    if (a.lang !== undefined && !isValidLang(a.lang)) refuse("shape", "say.lang must be a BCP 47 language tag (at most 35 ASCII characters, e.g. 'en', 'ja', 'pt-BR')", "say {text, lang: 'en'} — or omit lang when unknown");
    const body = { text: a.text, ...(a.to ? { to: a.to } : {}), ...(a.lang !== undefined ? { lang: a.lang } : {}), ...spokenOf(a, w.now()) };
    rateCheck(w, actor, "say", utf8Len(JSON.stringify(body))); const seq = w.append({ kind: "say", actor, body }); (w.sayQ ??= []).push(seq); return { ok: true, seq }; },
  undo: (w, actor, a) => commit(w, actor, "undo", a, (ctx) => stored(buildUndo(ctx, a, w))),
  caption: (w, actor, a) => commit(w, actor, "caption", a, (ctx) => {
    const n = normalizeCaptionArgs(a); if (!n.ok) refuse("shape", n.why, "caption {id, session, n, t0, t1, text, speaker?, title?} | {id, session, end: true}");
    const id = n.args.id; const e = ctx.st.entities[id]; if (!e) refuse("not-found", `nothing here called ${id}`, "look lists what's here");
    const args = { ...n.args, gen: Number.isSafeInteger(a.gen) && a.gen >= 0 ? a.gen : 0 };
    const why = captionRefusal(e.c.captions, args); if (why) refuse("caption", why, "a resend of a line already written is refused: read that as its receipt");
    ctx.cap = { kind: "caption", ids: [id], comps: ["captions"] };
    const next = foldCaption(e.c.captions, args);
    return [next ? setOp(id, "captions", next) : delOp(id, "captions")];
  }),
};
const BATCH_VERBS = {
  sky: (w, actor, a) => commit(w, actor, "sky", a, (ctx) => buildSky(ctx, a, w)),
  weather: (w, actor, a) => commit(w, actor, "weather", a, (ctx) => buildWeather(ctx, a, w)),
  sculpt: (w, actor, a) => commit(w, actor, "sculpt", a, (ctx) => buildSculpt(ctx, a)),
  batch(w, actor, a) { return commit(w, actor, "batch", a, (ctx) => buildBatch(ctx, a, w)); },
  // This is the fork's copy of its parent (server/world-log.ts forkWorld). It is logged under its own verb, so a reader can
  // tell inherited things from new ones (PROTOCOL §13). Each value is written as the parent holds it. The gate still
  // checks rights, shapes, ids and locks. No builder or follow-up runs, so nothing adds defaults, rounds a value, stamps a
  // time or sets a home. Only forkCopy (authority.js) reaches this verb, and no request word does.
  "fork-copy"(w, actor, a) {
    if (!CTX.forking) refuse("rights", "fork-copy is the server's own copy of a world into its fork; it isn't a request", "fork a world with the fork request (an owner of the source)");
    if (!Array.isArray(a.requests)) refuse("shape", "fork-copy takes its requests as a list, each one {verb, args}", "send the requests as a list of {verb, args} objects");
    return commit(w, actor, "fork-copy", a, () => a.requests.flatMap((q, i) => {
      const { verb, args: x } = q && typeof q === "object" ? q : {};
      if (!x || typeof x !== "object" || Array.isArray(x)) refuse("shape", `request ${i} of the fork's copy has no args object, and each request needs one`, "give each request its args object");
      if (verb === "create" && x.components !== undefined && (!x.components || typeof x.components !== "object" || Array.isArray(x.components)))
        refuse("shape", `request ${i} of the fork's copy is a create, and its components must be an object`, "give the components as an object of names and values");
      if (verb === "delete" && !(typeof x.component === "string" && x.component)) refuse("shape", `request ${i} of the fork's copy is a delete that names no component`, "name the component that the delete removes");
      return verb === "create" ? createOps(x.id, { ...x.components, ...(x.model !== undefined ? { model: x.model } : {}) })
        : verb === "set" ? [setOp(x.id, x.component, x.value)]
          : verb === "delete" ? [delOp(x.id, x.component)]
            : refuse("shape", `each fork-copy request must be a create, a set or a delete, but request ${i} was ${JSON.stringify(verb)}`, "copy each thing with a create, and each world value with a set or a delete"); }));
  },
};
function buildBatch(ctx, a, w) { {
      const all = []; let st = ctx.st; let work = null;
      const forget = (x) => { SPATIAL.delete(x); scriptMemo.delete(x); };
      if ("ops" in a) refuse("shape", "batch {ops} is now batch {requests}: nothing ran", "send {verb: 'batch', args: {requests: [{verb, args}, …]}}");
      (a.requests ?? []).forEach((o, i) => {
        if (!o || typeof o !== "object" || Array.isArray(o)) refuse("shape", `batch request ${i} is {verb, args}, got ${JSON.stringify(o)}`, "batch takes requests [{verb, args}, …]", { index: i });
        if (o.args !== undefined && (!o.args || typeof o.args !== "object" || Array.isArray(o.args))) refuse("shape", `batch request ${i}: args is an object, got ${JSON.stringify(o.args)}`, "batch takes requests [{verb, args}, …]", { index: i });
        const bad = validate(o.verb, o.args ?? {}) ?? (o.verb === "create" && o.args?.place ? validate("place", { ...o.args.place, id: "x" }) : null);
        if (bad) { const { code, reason, fix, ...rest } = bad; refuse(code, `batch request ${i}${o.verb === "create" && o.args?.place && !validate(o.verb, o.args ?? {}) ? " place" : ""}: ${reason}`, fix, { ...rest, index: i }); }
      });
      (a.requests ?? []).forEach((o, i) => {
        clockCheck(`a batch of ${a.requests.length} requests`);
        const B = { create: buildCreate, set: buildSet, delete: buildDelete, place: buildPlace, turn: buildTurn,
          sky: (c, x) => buildSky(c, x, w), weather: (c, x) => buildWeather(c, x, w) }[o.verb];
        if (!B) refuse("shape", `batch request ${i}: '${o.verb}' can't go in a batch`, `batch takes ${BATCH_OPS.join(", ")}`);
        const sub = { ...ctx, st, launches: undefined, lifts: undefined };
        let ops; try { ops = B(sub, o.args ?? {}); } catch (e) { if (e instanceof Refusal) { e.index = i; } throw e; }
        if (!work) { work = cowState(ctx.st); VOLATILE.add(work.entities); }
        all.push(...ops); st = applyCow(work, ops); forget(st); sub.refs.forEach((r) => ctx.refs.add(r));
        if (sub.cap) ctx.cap = sub.cap;
        if (sub.launches) { (ctx.launches ??= []).push(...sub.launches); sub.launches = undefined; }
        if (sub.lifts) ctx.lifts = [...new Set([...(ctx.lifts ?? []), ...sub.lifts])].sort();
      });
      return all;
} }
const VAR_RATE_MAX = 20;
const VAR_RATE_MS = 1000;
function checkVarRate(w, actor, ownerId, name) {
  const now = typeof w.pace === "function" ? w.pace() : w.now();
  const map = (w.__varRate ??= new Map());
  if (map.size > 2048) {
    for (const [k, ts] of map) {
      while (ts.length && now - ts[0] >= VAR_RATE_MS) ts.shift();
      if (!ts.length) map.delete(k);
    }
  }
  const key = `${actor}\0${ownerId}\0${name}`;
  let ts = map.get(key);
  if (!ts) { ts = []; map.set(key, ts); }
  while (ts.length && now - ts[0] >= VAR_RATE_MS) ts.shift();
  if (ts.length >= VAR_RATE_MAX) {
    refuse("rate", `at most ${VAR_RATE_MAX} writes per second for ${ownerId}/var:${name}`, "slow down and wait a moment before writing again");
  }
  ts.push(now);
}
function canEditVarOwner(w, st, actor, ownerId, comp) {
  if (roleOf(st, actor) === "owner") return true;
  if (ownerId === "@world") return may(st, actor, "editWorld");
  return !lacks(w, st, actor, { op: "set", id: ownerId, comp });
}
function isKnownToWorld(w, st, actorId) {
  if (w.presence?.bodies?.[actorId]) return true;
  if (w.present?.()?.some((p) => p?.id === actorId)) return true;
  if (st.entities?.["@world"]?.c?.[`roles:${actorId}`]) return true;
  if (w.actors?.()?.has?.(actorId)) return true;
  if (typeof w.knownActor === "function" && w.knownActor(actorId)) return true;
  return false;
}
const VAR_VERBS = {
  "item-save"(w, actor, a) {
    return saveItem(w, actor, a);
  },
  var(w, actor, a) {
    const st = w.state();
    if (!st.entities[a.id]) refuse("not-found", `no thing called '${a.id}'`, "look lists what's here", { didYouMean: UP.guessEntity(String(a.id), st) });
    const found = resolveVar(st, a.id, a.name);
    if (!found) {
      refuse("not-found", `no variable '${a.name}' in scope from '${a.id}'`, "check the variable name (var:<name>) on the thing, its object-root, or @world", { didYouMean: UP.guess(String(a.name), varsInScope(st, a.id)) });
    }
    const { ownerId, comp, resolved } = found;
    let targetActor = null;
    if (resolved.per === "world") {
      if (a.for !== undefined) refuse("doesnt-apply", `${ownerId}.${comp} is per: 'world', not per: 'person'`, "omit 'for' when setting a world-scoped variable");
    } else {
      targetActor = a.for !== undefined ? a.for : actor;
      if (!isIdentity(targetActor)) refuse("shape", `for ${JSON.stringify(targetActor)} is not a valid person identity`, "pass an identity (u-…) or omit 'for' to write your own value");
      if (targetActor !== actor) {
        if (!canEditVarOwner(w, st, actor, ownerId, comp)) {
          refuse("rights", `writing ${ownerId}.${comp} for someone else needs edit rights on ${ownerId}; ${youHold(st, actor)}`, "omit 'for' to write your own value, or ask someone who may edit this thing");
        }
        if (!isKnownToWorld(w, st, targetActor)) {
          refuse("not-here", `for '${targetActor}' names nobody who is here or known to this world`, "pass the identity of someone currently present or already known to this world");
        }
      }
    }
    checkVarRate(w, actor, ownerId, a.name);
    const canEdit = canEditVarOwner(w, st, actor, ownerId, comp);
    if (resolved.changedBy === "rules") {
      if (!canEdit) {
        refuse("read-only-var", `${ownerId}.${comp} is changedBy 'rules' — only someone who may edit ${ownerId} may set it by hand; ${youHold(st, actor)}`, `ask someone who may edit ${ownerId}, or change var:${a.name}.changedBy`);
      }
    } else if (!admits(st, actor, resolved.changedBy)) {
      refuse("read-only-var", `${ownerId}.${comp} requires role '${resolved.changedBy}' to change; ${youHold(st, actor)}`, `ask someone with the '${resolved.changedBy}' role or above`);
    }
    const badVal = validateVarValue(resolved, a.value, st);
    if (badVal) refuse(badVal.code, `${ownerId}.${comp}: ${badVal.reason}`, badVal.fix);
    const addr = `${ownerId}/${comp}`;
    if (targetActor && resolved.keep === "world") w.playValues?.loadActor?.(targetActor, st);
    const { changed } = w.play.set(addr, a.value, {
      actor: targetActor,
      keep: resolved.keep,
      seenBy: resolved.seenBy,
      by: actor,
      ts: Math.floor(w.now()),
    });
    if (resolved.keep === "world") w.playValues?.markDirty?.("world", targetActor);
    if (changed) {
      w.emitEvent?.({
        event: "changed",
        from: ownerId,
        thing: ownerId,
        by: actor,
        data: { var: a.name, name: a.name, address: addr, ...(targetActor ? { for: targetActor } : {}) },
        ts: Math.floor(w.now()),
      });
    }
    const canRead = mayRead({ actor: targetActor, seenBy: resolved.seenBy }, actor, st, CTX.isAnon(actor));
    return {
      ok: true,
      id: ownerId,
      ...(ownerId !== a.id ? { foundOn: ownerId } : {}),
      name: a.name,
      address: addr,
      ...(targetActor ? { for: targetActor } : {}),
      ...(canRead ? { value: a.value, changed } : {}),
    };
  },
  pull(w, actor, a) {
    const isNumTo = typeof a.to === "number" && Number.isFinite(a.to);
    if (!isNumTo && a.to !== "next" && a.to !== "release") {
      refuse("shape", "pull.to must be a finite number (0..1), 'next', or 'release'", "e.g. pull {id: 'lever-1', to: 0.7}");
    }
    const st = w.state();
    const e = st.entities[a.id];
    if (!e) refuse("not-found", `no thing called '${a.id}'`, "look lists what's here", { didYouMean: UP.guessEntity(String(a.id), st) });
    if (offChain(st, a.id)) refuse("disabled", `${a.id} is switched off`, "enable the thing before pulling it");
    const rawLever = e.c.lever;
    if (!rawLever || typeof rawLever !== "object") {
      refuse("doesnt-apply", `${a.id} has no lever component`, "pull only applies to things with a lever component");
    }
    const cfg = leverConfig(rawLever);
    // Permission check (role or tag)
    const allowed = typeof cfg.who === "string" && cfg.who.startsWith("tag:")
      ? matchesWho(cfg.who, roleOf(st, actor), getTrustedTagsFor(w, st, actor, a.id))
      : admits(st, actor, cfg.who);
    if (!allowed) {
      refuse("rights", `you are not permitted to pull ${a.id}; ${youHold(st, actor)}`, `lever.who requires ${JSON.stringify(cfg.who)}`);
    }
    // Distance check (<= lever.range)
    const me = w.presence?.bodies?.[actor];
    if (!me || !Array.isArray(me.at)) {
      refuse("not-here", "your body isn't in the world yet", "move {to: [x, y, z]} first");
    }
    const wt = worldT(st, a.id);
    let targetPos = wt.pos;
    if (Array.isArray(cfg.grip?.pos) && cfg.grip.pos.length === 3) {
      const gp = qrot(wt.q, [cfg.grip.pos[0] * wt.scale[0], cfg.grip.pos[1] * wt.scale[1], cfg.grip.pos[2] * wt.scale[2]]);
      targetPos = [wt.pos[0] + gp[0], wt.pos[1] + gp[1], wt.pos[2] + gp[2]];
    }
    const d = Math.min(dist(me.at, targetPos), dist(gripPoint(me), targetPos));
    if (d > cfg.range + 1e-9) {
      refuse("too-far", `${a.id} is ${r3(d)} m away; its lever.range is ${cfg.range} m`, "move closer to the lever first");
    }
    // Single-holder steal gate
    const holds = (w.presence.leverHolds ??= Object.create(null));
    const holder = holds[a.id] ?? null;
    if (holder && holder.by !== actor && !cfg.steal) {
      refuse("busy", `${said(holder.by)} is currently holding ${a.id} (lever.steal is false)`, "wait until they release it");
    }
    const now = Math.floor(w.now());
    const addr = `${a.id}/lever.value`;
    const prevVal = readLeverValue(st, w.play, a.id) ?? cfg.start;
    let nextVal;
    if (a.to === "release") {
      nextVal = cfg.release === "return" ? cfg.start : prevVal;
    } else if (a.to === "next") {
      nextVal = stepLeverNext(cfg, prevVal);
    } else {
      nextVal = quantizeLeverValue(cfg, a.to);
    }
    const valueChanged = Math.abs(nextVal - prevVal) > 1e-12;
    if (w.play) {
      w.play.set(addr, nextVal, {
        actor: null,
        keep: "world",
        seenBy: "everyone",
        by: actor,
        ts: now,
      });
      w.playValues?.markDirty?.("world", null);
    }
    if (a.to === "release") {
      const prevHolder = holder?.by ?? actor;
      if (holder) {
        delete holds[a.id];
        w.presenceDirty = true;
      }
      if (valueChanged && allowLeverChangedEvent(w, a.id, now)) {
        w.emitEvent?.({
          event: "changed",
          from: a.id,
          thing: a.id,
          by: actor,
          data: { field: "lever.value", value: nextVal, prev: prevVal },
          ts: now,
        });
      }
      w.emitEvent?.({
        event: "drop",
        from: a.id,
        thing: a.id,
        by: prevHolder,
        data: { value: nextVal, release: cfg.release },
        ts: now,
      });
      return { ok: true, id: a.id, value: nextVal, changed: valueChanged, release: cfg.release };
    }
    const isNewGrab = !holder || holder.by !== actor;
    if (holder && holder.by !== actor) {
      w.emitEvent?.({
        event: "drop",
        from: a.id,
        thing: a.id,
        by: holder.by,
        data: { value: prevVal, stolenBy: actor },
        ts: now,
      });
    }
    holds[a.id] = { by: actor, since: now };
    w.presenceDirty = true;
    if (isNewGrab) {
      w.emitEvent?.({
        event: "grab",
        from: a.id,
        thing: a.id,
        by: actor,
        data: { value: nextVal },
        ts: now,
      });
    }
    if (valueChanged && allowLeverChangedEvent(w, a.id, now)) {
      w.emitEvent?.({
        event: "changed",
        from: a.id,
        thing: a.id,
        by: actor,
        data: { field: "lever.value", value: nextVal, prev: prevVal },
        ts: now,
      });
    }
    return { ok: true, id: a.id, value: nextVal, changed: valueChanged, held: true };
  },
  note(w, actor, a) {
    if (typeof a.note !== "number" || !Number.isFinite(a.note) || a.note < 0 || a.note > 127) {
      refuse("shape", "note.note must be a finite MIDI note number 0..127", "e.g. note {id: 'piano-1', note: 60, phase: 'on'}");
    }
    if (a.velocity !== undefined && (typeof a.velocity !== "number" || !Number.isFinite(a.velocity) || a.velocity < 0 || a.velocity > 1)) {
      refuse("bounds", "note.velocity must be 0..1", "e.g. velocity: 0.8");
    }
    const now = Math.floor(w.now());
    const st = w.state();
    // phase: "off" is ALWAYS permitted (bypasses who, maxRange/dist, rate, disabled) so stuck notes can always be released!
    if (a.phase === "off") {
      const midi = Math.max(0, Math.min(127, Math.round(a.note)));
      const released = trackNoteOff(w, actor, a.id, midi);
      const rawInst = st.entities[a.id]?.c?.instrument;
      let snappedReleased = false;
      if (!released && rawInst && typeof rawInst === "object") {
        const cfg = instrumentConfig(rawInst);
        const snapped = snapNoteToScale(midi, cfg.scale, cfg.rootNote);
        if (snapped !== midi) snappedReleased = trackNoteOff(w, actor, a.id, snapped);
      }
      w.emitEvent?.({
        event: "note",
        from: a.id,
        thing: a.id,
        by: actor,
        data: { id: a.id, note: midi, velocity: 0, phase: "off" },
        ts: now,
      });
      w.onNote?.({ id: a.id, note: midi, velocity: 0, phase: "off", by: actor, ts: now });
      return { ok: true, id: a.id, note: midi, phase: "off", released: released || snappedReleased };
    }
    // phase: "on"
    const e = st.entities[a.id];
    if (!e) refuse("not-found", `no thing called '${a.id}'`, "look lists what's here", { didYouMean: UP.guessEntity(String(a.id), st) });
    if (offChain(st, a.id)) refuse("disabled", `${a.id} is switched off`, "enable the thing before playing it");
    const rawInst = e.c.instrument;
    if (!rawInst || typeof rawInst !== "object") {
      refuse("doesnt-apply", `${a.id} has no instrument component`, "note only applies to things with an instrument component");
    }
    const cfg = instrumentConfig(rawInst);
    const allowed = typeof cfg.who === "string" && cfg.who.startsWith("tag:")
      ? matchesWho(cfg.who, roleOf(st, actor), getTrustedTagsFor(w, st, actor, a.id))
      : admits(st, actor, cfg.who);
    if (!allowed) {
      refuse("rights", `you are not permitted to play ${a.id}; ${youHold(st, actor)}`, `instrument.who requires ${JSON.stringify(cfg.who)}`);
    }
    const me = w.presence?.bodies?.[actor];
    if (!me || !Array.isArray(me.at)) {
      refuse("not-here", "your body isn't in the world yet", "move {to: [x, y, z]} first");
    }
    const wt = worldT(st, a.id);
    const d = Math.min(dist(me.at, wt.pos), dist(gripPoint(me), wt.pos));
    if (d > cfg.maxRange + 1e-9) {
      refuse("too-far", `${a.id} is ${r3(d)} m away; its instrument.maxRange is ${cfg.maxRange} m`, "move closer to the instrument first");
    }
    const rc = checkNoteRate(w, actor, now);
    if (!rc.ok) {
      refuse("rate", `note rate limit exceeded (${rc.limit}/s ${rc.scope})`, "slow down note-on rate");
    }
    const snapped = snapNoteToScale(a.note, cfg.scale, cfg.rootNote);
    const velocity = a.velocity !== undefined ? a.velocity : 0.8;
    trackNoteOn(w, actor, a.id, snapped, velocity, now);
    w.emitEvent?.({
      event: "note",
      from: a.id,
      thing: a.id,
      by: actor,
      data: { id: a.id, note: snapped, velocity, phase: "on" },
      ts: now,
    });
    w.onNote?.({ id: a.id, note: snapped, velocity, phase: "on", by: actor, ts: now });
    return { ok: true, id: a.id, note: snapped, velocity, phase: "on" };
  },
  "ui-act"(w, actor, a) {
    const st = w.state();
    const now = Math.floor(w.now());
    const e = st.entities[a.id];
    if (!e) refuse("not-found", `no thing called '${a.id}'`, "look lists what's here", { didYouMean: UP.guessEntity(String(a.id), st) });
    if (a.id !== "@world" && offChain(st, a.id)) refuse("disabled", `${a.id} is switched off`, "enable the thing first");
    const compName = typeof a.canvas === "string" && a.canvas ? `ui-canvas:${a.canvas}` : "ui-canvas";
    const def = e.c?.[compName];
    if (!def || typeof def !== "object") {
      refuse("doesnt-apply", `${a.id} has no '${compName}' component`, "ui-act requires a ui-canvas component");
    }
    const who = def.who ?? "basic";
    const allowed = typeof who === "string" && who.startsWith("tag:")
      ? matchesWho(who, roleOf(st, actor), getTrustedTagsFor(w, st, actor, a.id))
      : admits(st, actor, who);
    if (!allowed) {
      refuse("rights", `you are not permitted to use ${a.id}.${compName}; ${youHold(st, actor)}`, `ui-canvas.who requires ${JSON.stringify(who)}`);
    }
    const space = def.space ?? (a.id === "@world" ? "hud" : "world");
    if (space === "world" && a.id !== "@world") {
      const me = w.presence?.bodies?.[actor];
      if (!me || !Array.isArray(me.at)) refuse("not-here", "your body isn't in the world yet", "move {to: [x, y, z]} first");
      const wt = worldT(st, a.id);
      const maxRange = typeof def.maxRange === "number" ? def.maxRange : DEFAULT_UI_MAX_RANGE;
      const d = Math.min(dist(me.at, wt.pos), dist(gripPoint(me), wt.pos));
      if (d > maxRange + 1e-9) {
        refuse("out-of-reach", `${a.id} is ${r3(d)} m away; its ui-canvas.maxRange is ${maxRange} m`, "move closer first");
      }
    }
    const node = def.doc && typeof def.doc === "object" ? findUiNode(def.doc, a.node) : null;
    if (def.doc && typeof def.doc === "object" && !node) {
      refuse("not-found", `no UiNode '${a.node}' on ${a.id}.${compName}`, "check node id");
    }
    if (node?.kind === "text-input" && muteOf(w, actor)) {
      refuse("muted", "you are muted and cannot submit text-input", "wait for your mute to end");
    }
    const action = typeof a.action === "string" ? a.action : (node?.action ?? a.node);
    w.emitEvent?.({
      event: "ui",
      from: a.id,
      thing: a.id === "@world" ? null : a.id,
      by: actor,
      data: { canvas: a.canvas ?? null, node: a.node, action, ...(a.value !== undefined ? { value: a.value } : {}) },
      ts: now,
    });
    return { ok: true, id: a.id, node: a.node, action };
  },
};
export { BATCH_VERBS, FOUNDING_VERBS, SAY_VERBS, SCHEMA_VERBS, VAR_VERBS, WRITE_VERBS };
