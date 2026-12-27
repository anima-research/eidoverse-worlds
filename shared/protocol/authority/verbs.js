import { cowState, applyCow, DIALECT, VERSION, emptyState, isIdentity, keyOk, utf8Len } from "../fold.js";
import { checkRequires, KNOWN_FEATURES, NEW_WORLD_FEATURES, OBJECT_ROOTS } from "../features.js";
import { NEWER_ENGINE } from "../hello.js";
import { valueCheck } from "./checks.js";
import { COMPONENTS, STATUSES, defOf } from "../component-spec.js";
import { normalizeCaptionArgs, captionRefusal, foldCaption } from "../../captions.js";
import { effectFor, ESSENTIAL_NAMES } from "../../particle-effects.js";
import { CTX, UP } from "./ctx.js";
import { BATCH_OPS, validate } from "../verb-spec.js";
import { Refusal, refuse } from "./refuse.js";
import { VOLATILE, createOps, delOp, nonce16, setOp } from "./storage.js";
import { stored } from "./storage.js"; // separate from line 11 so scale-check's mutant anchor on line 11 stays verbatim
import { SPATIAL, clockCheck, spend } from "./spatial.js";
import { effective, muteOf, roleOf, youHold } from "./rights.js";
import { canWriteVar, resolveVar, validateVarValue, varSaveAddress, varSchemaSig, varStartValue } from "../../vars.js";
import { buildPublish, buildUpdate } from "./blueprints.js";
import { buildSculpt, buildSky, buildUndo, buildWeather } from "./undo.js";
import { scriptCeiling, scriptDefaults, scriptMemo } from "./scripts.js";
import { CAPACITY, CAPACITY_CEILING } from "./capacity.js";
import { SAY_MAX, admit, lacks, needWords, rateCheck, spokenOf } from "./gate.js";
import { descendants } from "./math.js";
import { rigOf } from "../../default-lighting.js";
import { NEW_WORLD_SPEECH } from "../../speech.js";
import { requestOf, buildCreate, buildDelete, buildPlace, buildSet, buildTurn, changeEntry, commit } from "./writes.js";

const FOUNDING_VERBS = {
  "create-world"(w, actor, a) {
    if (w.exists) refuse("exists", `world '${w.name}' exists`, "you're in it already: look shows what's here; help shows your role");
    if (a.dry) return { ok: true, dry: true, would: { found: w.name, you: "owner", title: a.title ?? w.name } };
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
      // a new world's tone curve is Neutral (absent stays ACES for every world before it) and its floor the tiles (absent
      // stays the plain one); a fork copies its parent's. And it is founded with a light of its own (shared/default-lighting.js): a
      // directional light thing anyone may move or delete, and an ambient colour, which puts the scene's plain lights out.
      // The light is part of the founding, so nobody's undo takes away one they never made
      ...(a.from?.seq === undefined ? [setOp("@world", "environment", { tonemapMode: "neutral", ...rig.environment }), setOp("@world", "ground", { style: "tiles" }),
        ...createOps(rig.id, { ...rig.components, ...(requires.includes(OBJECT_ROOTS) ? { "object-root": {} } : {}) })] : [])];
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
};
const SAY_VERBS = {
  say(w, actor, a) { if (!a.text) refuse("shape", "say needs text", "");
    { const m = muteOf(w, actor, "chat"); if (m)
      refuse("muted", `you're muted in this world's chat${m.until !== undefined ? ` until ${new Date(m.until).toISOString()}` : ""}${m.reason ? ` (${m.reason})` : ""}`, "it ends on its own; the moderator who muted you can lift it sooner", { until: m.until ?? null }); }
    if (typeof a.text !== "string" || a.text.length > SAY_MAX) refuse("too-big", `a say is at most ${SAY_MAX} characters (this one is ${String(a.text).length})`, "split it, or put a long text in a blob");
    if (a.to !== undefined && (typeof a.to !== "string" || a.to.length > 64)) refuse("shape", "say.to names one person: a string of at most 64 characters", "say {text, to: '<identity>'}");
    const body = { text: a.text, ...(a.to ? { to: a.to } : {}), ...spokenOf(a, w.now()) };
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
const PLAY_VERBS = {
  "reset-play"(w, actor, a) {
    const st = w.state();
    const target = a.id;
    if (target !== undefined && target !== "@world") {
      if (!st.entities[target]) refuse("not-found", `no thing called '${target}'`, "look lists what's here", { didYouMean: UP.guessEntity(String(target), st) });
      const miss = lacks(w, st, actor, { op: "set", id: target, comp: "transform" });
      if (miss) refuse("rights", `reset-play on ${target} needs ${needWords(miss)}; ${youHold(st, actor)}`, "ask someone who may edit this thing", { needs: miss });
    } else {
      const miss = lacks(w, st, actor, { op: "set", id: "@world", comp: "about" });
      if (miss) refuse("rights", `reset-play across the world needs ${needWords(miss)}; ${youHold(st, actor)}`, "ask an owner or someone with editWorld", { needs: miss });
    }
    if (!w.play) return { ok: true, cleared: 0, canRestore: false };
    if (a.restore === true) {
      const r = w.play.undoResetPlay();
      return { ok: true, restored: r.restored };
    }
    const ids = target !== undefined && target !== "@world" ? new Set([target, ...descendants(st, target)]) : null;
    const r = w.play.resetPlay({ ids, saves: a.saves === true, boards: a.boards === true });
    return { ok: true, cleared: r.cleared, canRestore: r.canRestore };
  },
  var(w, actor, a) {
    if (!Object.hasOwn(a, "value")) refuse("missing-arg", "var needs 'value'", "var {id?, name, value, for?}");
    const st = w.state();
    const startId = a.id ?? "@world";
    if (startId !== "@world" && !st.entities[startId]) {
      refuse("not-found", `no thing called '${startId}'`, "look lists what's here", { didYouMean: UP.guessEntity(String(startId), st) });
    }
    const found = resolveVar(st, startId, a.name);
    if (!found) {
      refuse("not-found", `no variable '${a.name}' in scope from ${startId}`, "declare var:<slug> on this thing, an enclosing object-root, or @world");
    }
    const { entityId, key, comp, def } = found;
    const role = roleOf(st, actor);
    const eff = effective(st, actor);
    const canEdit = entityId === "@world"
      ? role === "owner"
      : !lacks(w, st, actor, { op: "set", id: entityId, comp });
    const allowed = canWriteVar(st, entityId, def, actor, role, {
      holds: w.presence?.holds,
      occupants: w.presence?.occupants,
      wearers: w.presence?.wearers,
      eff,
      canEdit,
    });
    if (!allowed) {
      refuse("read-only-var", `${entityId}.${comp} cannot be written directly by you (changedBy: ${JSON.stringify(def.changedBy ?? (def.keep === "local" ? "basic" : "rules"))})`, "only authorized roles, holders, occupants, wearers, or rules may change this variable");
    }
    const seenBy = def.seenBy ?? "everyone";
    if (seenBy !== "self" && ["text", "list", "json"].includes(def.type)) {
      const m = muteOf(w, actor, "chat");
      if (m) {
        refuse("muted", `you're muted in this world's chat${m.until !== undefined ? ` until ${new Date(m.until).toISOString()}` : ""}${m.reason ? ` (${m.reason})` : ""}`, "it ends on its own; the moderator who muted you can lift it sooner", { until: m.until ?? null });
      }
    }
    const per = def.per ?? "world";
    let targetActor = null;
    if (per === "person") {
      targetActor = a.for ?? actor;
      if (!isIdentity(targetActor)) refuse("shape", `var.for must be a valid identity, got ${JSON.stringify(targetActor)}`, "omit 'for' to write your own value, or pass a person's identity");
      if (targetActor !== actor && !canEdit && role !== "owner") {
        refuse("rights", `writing ${entityId}.${comp} for another person requires edit rights or owner`, "omit 'for' to write your own value");
      }
    } else if (a.for !== undefined) {
      refuse("shape", `${entityId}.${comp} is per: 'world' and does not take 'for'`, "omit 'for' for world-scoped variables");
    }
    const checked = validateVarValue(def, a.value);
    if (!checked.ok) refuse(checked.code, `${entityId}.${comp}: ${checked.reason}`, "send a value matching the variable's type and bounds");
    const address = varSaveAddress(entityId, key, def);
    const schemaSig = varSchemaSig(def);
    const defaultValue = varStartValue(def);
    const keep = def.keep ?? "live";
    if (!w.play) return { ok: true, id: entityId, name: key, address, value: checked.value, changed: false };
    const r = w.play.set(address, checked.value, {
      per,
      keep,
      seenBy,
      actorId: targetActor,
      schemaSig,
      defaultValue,
      by: actor,
      ts: w.now(),
    });
    if (!r.ok) refuse(r.code, r.reason, "keep variable values within play store limits");
    return { ok: true, id: entityId, name: key, address, value: checked.value, changed: r.changed };
  },
  "my-world-data"(w, actor, a) {
    if (a.op === "read") {
      const vars = {};
      const leaderboards = {};
      if (w.play) {
        for (const e of w.play.entriesForActor(actor)) {
          if (e.seenBy === "nobody") continue;
          vars[e.address] = e.value;
        }
        for (const e of w.play.entriesWorld()) {
          if (e.id === "@world" && e.base === "leaderboard" && e.field === "entries" && Array.isArray(e.value)) {
            const idx = e.value.findIndex((row) => row && typeof row === "object" && (row.actorId === actor || row.id === actor || row.person === actor));
            if (idx >= 0) {
              const row = e.value[idx];
              const boardKey = e.comp.includes(":") ? e.comp.slice(e.comp.indexOf(":") + 1) : e.comp;
              leaderboards[boardKey] = { score: row.score ?? 0, rank: idx + 1, at: row.at ?? row.ts ?? null };
            }
          }
        }
      }
      return { ok: true, vars, leaderboards };
    }
    // op === "erase"
    let cleared = 0;
    if (w.playValues && typeof w.playValues.forgetActor === "function") {
      cleared += w.playValues.forgetActor(actor).ramRemoved;
    } else if (w.play) {
      cleared += w.play.forgetActor(actor);
    }
    if (w.play) {
      const st = w.state();
      for (const e of [...w.play.entriesWorld()]) {
        if (e.id === "@world" && e.base === "leaderboard" && e.field === "entries" && Array.isArray(e.value)) {
          const next = e.value.filter((row) => !(row && typeof row === "object" && (row.actorId === actor || row.id === actor || row.person === actor)));
          if (next.length !== e.value.length) {
            w.play.set(e.address, next, { per: "world", keep: e.keep, seenBy: e.seenBy, schemaSig: e.schemaSig });
            cleared++;
          }
        } else if (e.base === "var") {
          const def = st.entities[e.id]?.c?.[e.comp];
          if (def?.type === "person" && e.value === actor) {
            w.play.set(e.address, null, { per: "world", keep: e.keep, seenBy: e.seenBy, schemaSig: e.schemaSig, defaultValue: varStartValue(def) });
            cleared++;
          } else if (def?.type === "list" && def?.of === "person" && Array.isArray(e.value)) {
            const next = e.value.filter((x) => x !== actor);
            if (next.length !== e.value.length) {
              w.play.set(e.address, next, { per: "world", keep: e.keep, seenBy: e.seenBy, schemaSig: e.schemaSig, defaultValue: varStartValue(def) });
              cleared++;
            }
          }
        }
      }
    }
    return { ok: true, cleared };
  },
};
export { BATCH_VERBS, FOUNDING_VERBS, PLAY_VERBS, SAY_VERBS, SCHEMA_VERBS, WRITE_VERBS };
