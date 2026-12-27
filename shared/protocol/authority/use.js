import { bodyOf } from "../../components.js";
import { inOccupyReach, OCCUPY_REACH } from "../../socket-body.js";
import { grabOf } from "../../grab.js";
import { REDACTED } from "../fold.js";
import { COMPONENTS, PENDULUM, unitTransform } from "../component-spec.js";
import { r3 } from "../round.js";
import { CTX, UP } from "./ctx.js";
import { Refusal, cantRun, idSaid, refuse, said, unseen } from "./refuse.js";
import { delOp, isE, lockedC, setOp } from "./storage.js";
import { ancestors, qrot, worldT } from "./math.js";
import { partsIn, objectAabb, objectGeom, seenAround } from "./spatial.js";
import { boxOfM, geomE } from "./catalogue.js";
import { implicitOpens, isSocketC, socketsOf, toggleOf } from "./sockets.js";
import { objectIn } from "../objects.js";
import { admits, roleOf } from "./rights.js";
import { whoWords } from "../roles.js";
import { matchesWho } from "../../tags.js";
import { getTrustedTagsFor } from "../../rules.js";
import { actorMeetsWho, buildDoorCard, fireTeleporter } from "../../teleporter.js";
const ABSENT_MAX_AMP = 1.1;
const HIT_AABB_MARGIN = 0.25;

/** Validate raycast `use` hit coordinates (`point`, `normal`, `uv`) against `rawId`'s local AABB.
 *  Clamps `uv` to `[0, 1]^2`, normalizes `normal`, and drops forged `point` values > 0.25 m outside `rawId`'s local AABB. */
export function validateUseHit(st, rawId, args) {
  if (!args || typeof args !== "object") return {};
  const src = args.hit && typeof args.hit === "object" && !Array.isArray(args.hit)
    ? { ...args.hit, ...args }
    : args;
  const out = {};
  if (Array.isArray(src.point) && src.point.length === 3 && src.point.every(Number.isFinite)) {
    const e = st?.entities?.[rawId];
    const g = e ? (geomE(e) ?? objectGeom(st, rawId)) : null;
    let lo = [-0.5, -0.5, -0.5];
    let hi = [0.5, 0.5, 0.5];
    if (g) {
      [lo, hi] = boxOfM(g);
    } else if (e?.c?.zone && typeof e.c.zone === "object") {
      const z = e.c.zone;
      if (z.shape === "box" && Array.isArray(z.size) && z.size.length === 3) {
        lo = [-Math.abs(z.size[0]) / 2, -Math.abs(z.size[1]) / 2, -Math.abs(z.size[2]) / 2];
        hi = [Math.abs(z.size[0]) / 2, Math.abs(z.size[1]) / 2, Math.abs(z.size[2]) / 2];
      } else if (Number.isFinite(z.radius) && z.radius > 0) {
        const hy = Number.isFinite(z.height) && z.height > 0 ? z.height / 2 : z.radius;
        lo = [-z.radius, -hy, -z.radius];
        hi = [z.radius, hy, z.radius];
      }
    }
    const p = src.point;
    const ok = p[0] >= lo[0] - HIT_AABB_MARGIN && p[0] <= hi[0] + HIT_AABB_MARGIN
      && p[1] >= lo[1] - HIT_AABB_MARGIN && p[1] <= hi[1] + HIT_AABB_MARGIN
      && p[2] >= lo[2] - HIT_AABB_MARGIN && p[2] <= hi[2] + HIT_AABB_MARGIN;
    if (ok) out.point = [r3(p[0]), r3(p[1]), r3(p[2])];
  }
  if (Array.isArray(src.normal) && src.normal.length === 3 && src.normal.every(Number.isFinite)) {
    const len = Math.hypot(src.normal[0], src.normal[1], src.normal[2]);
    if (len > 1e-6) {
      out.normal = [r3(src.normal[0] / len), r3(src.normal[1] / len), r3(src.normal[2] / len)];
    }
  }
  if (Array.isArray(src.uv) && src.uv.length === 2 && src.uv.every(Number.isFinite)) {
    out.uv = [
      r3(Math.max(0, Math.min(1, src.uv[0]))),
      r3(Math.max(0, Math.min(1, src.uv[1]))),
    ];
  }
  return out;
}
const requestOf = (...a) => UP.requestOf(...a);
const activate = (...a) => UP.activate(...a);
const commit = (...a) => UP.commit(...a);
const guess = (...a) => UP.guess(...a);
const guessEntity = (...a) => UP.guessEntity(...a);
const homeScale = (...a) => UP.homeScale(...a);
const lastTouch = (...a) => UP.lastTouch(...a);
const offRefuse = (...a) => UP.offRefuse(...a);
const rateCheck = (...a) => UP.rateCheck(...a);
const sameHome = (...a) => UP.sameHome(...a);
const occupantOf = (...a) => UP.occupantOf(...a);
const setOccupant = (...a) => UP.setOccupant(...a);
const occupantOn = (...a) => UP.occupantOn(...a);
const vec3s = (...a) => UP.vec3s(...a);

// an object with parts whose origin is at or above the top of their box hangs from its origin (objects.js originPlan)
const hungAtOrigin = (st, id) => { if (!partsIn(st, id).length) return false; const g = objectGeom(st, id); return !!g && g.box[1][1] <= 1e-3; };
function pivotOf(st, id) {
  const pv = st.entities[id]?.c.pivot?.pos; if (Array.isArray(pv) && pv.length === 3) return pv.slice();
  if (hungAtOrigin(st, id)) return [0, 0, 0];
  const t = worldT(st, id); const p = st.entities[id]?.c.parent?.to; const pb = p && objectAabb(st, p);
  return pb && pb.max[1] > t.pos[1] ? [0, r3((pb.max[1] - t.pos[1]) / t.scale[1]), 0] : null;
}
/** Where a swing's weight hangs, in its own frame before scale: its origin, or for an object with parts the middle of the
 *  underside of their box (where its origin stood before it moved to the hinge), so the rope is as long either way. */
function bobOf(st, id) {
  if (!partsIn(st, id).length) return [0, 0, 0];
  const g = objectGeom(st, id); if (!g) return [0, 0, 0]; const [lo, hi] = g.box;
  return [(lo[0] + hi[0]) / 2, lo[1], (lo[2] + hi[2]) / 2];
}
function reactionCap(ctx, id, comp, action) {
  const implicit = !ctx.st.entities[id]?.c.reactions?.[action] && action === "open" && implicitOpens(ctx.st.entities[id]);
  const lt = lastTouch(ctx.w, id, implicit ? "openable" : "reactions", { editsOnly: implicit, authored: true }); if (!lt) refuse("no-handler", `nobody set up '${action}' on ${id}`, `inspect {id: '${id}'} shows what it offers; a builder can set up '${action}' in its reactions, and asking again won't change it until then`);
  if (lt.actor == null) refuse("rights", `a purge erased who set up '${action}' on ${id}, so it acts for nobody`, `someone who may change ${id}'s reactions can set it up again`);
  ctx.requestExtra = { capability: { reaction: action, author: lt.actor, grantedAt: lt.seq } };
  ctx.cap = { kind: "reaction", ids: [id], comps: [comp], author: lt.actor, action };
}
function findRuleUseClause(st, targetId, action) {
  for (const [eid, ent] of Object.entries(st?.entities ?? {})) {
    for (const [comp, raw] of Object.entries(ent?.c ?? {})) {
      if (!comp.startsWith("rule:") || !raw || typeof raw !== "object" || raw.enabled === false) continue;
      const clauses = Array.isArray(raw.when) ? raw.when : (raw.when && typeof raw.when === "object" ? [raw.when] : []);
      for (const cl of clauses) {
        if (!cl || typeof cl !== "object" || cl.on !== "use") continue;
        const from = cl.from === undefined || cl.from === "self" || cl.from === "@self" ? eid : cl.from;
        if (from !== targetId && from !== "*") continue;
        if (action === null) {
          if (cl.hint === false) continue;
          return cl;
        }
        if (cl.action === undefined || cl.action === action) return cl;
      }
    }
  }
  return null;
}
/** The actions this asker is told a thing offers: all of them to a reader who inspects; else those in the thing as they
 *  perceive it (spatial.js seenAround: a hint: false handler isn't there). Asked only when no action is named, or
 *  to word a refusal: naming an action the thing has needs no list. */
const toldOf = (ctx, id, offers) => (CTX.seen ? actionsOf(seenAround(ctx.st, [id]), id).filter((x) => offers.includes(x)) : offers);
function buildUse(ctx, a) {
  // a thing a reader without inspect can't perceive was refused at the dispatch, just like one that isn't there
  const e = ctx.st.entities[a.id]; if (!e) refuse("not-found", `no '${a.id}'`, "", { didYouMean: guessEntity(a.id, ctx.st) });
  offRefuse(ctx.st, a.id, "used");
  // to a reader without inspect, a secret action (hint: false) they may not use is one the thing doesn't have: its name
  // answers as any other name it doesn't offer
  const barred = (x) => { const h = handlerOf(e, x); return !!CTX.seen && h?.hint === false && !!h.who && !admits(ctx.st, ctx.asker ?? ctx.actor, h.who); };
  const offers = actionsOf(ctx.st, a.id).filter((x) => !barred(x)); let t = null; const told = () => (t ??= toldOf(ctx, a.id, offers));
  if (a.action != null ? !offers.includes(a.action) : !told().length) {
    const old = Object.entries(ctx.st.entities["@world"]?.c ?? {}).find(([k, b]) => k.startsWith("imported-behavior:") && b?.attach === a.id);
    if (old) { const name = old[0].slice("imported-behavior:".length);
      refuse("no-runtime", `${a.id}${a.action != null ? `'s '${a.action}'` : ""} was handled by main's behaviour '${name}', carried by translation; the authority doesn't run it`, `re-install it as script:${name} and give ${a.id} a reaction that runs it`); }
  }
  // without an action, only what you're told it offers: a secret action (hint: false) runs only when it is named
  if (a.action == null && !told().length) {
    const ruleUse = findRuleUseClause(ctx.st, a.id, null);
    if (ruleUse) {
      if (ruleUse.who !== undefined) {
        const whoActor = ctx.asker ?? ctx.actor;
        const ok = typeof ruleUse.who === "string" && ruleUse.who.startsWith("tag:")
          ? matchesWho(ruleUse.who, roleOf(ctx.st, whoActor), getTrustedTagsFor(ctx.w, ctx.st, whoActor, a.id))
          : admits(ctx.st, whoActor, ruleUse.who);
        if (!ok) refuse("rights", `only ${typeof ruleUse.who === "string" && ruleUse.who.startsWith("tag:") ? ruleUse.who : whoWords(ruleUse.who)} may use ${a.id}`, "ask someone who can");
      }
      return { eventOnly: true, action: ruleUse.action ?? "use" };
    }
    if (Array.isArray(e.c.events?.on) && e.c.events.on.includes("use")) {
      const ew = e.c.events.who;
      if (ew !== undefined) {
        const whoActor = ctx.asker ?? ctx.actor;
        const ok = typeof ew === "string" && ew.startsWith("tag:")
          ? matchesWho(ew, roleOf(ctx.st, whoActor), getTrustedTagsFor(ctx.w, ctx.st, whoActor, a.id))
          : admits(ctx.st, whoActor, ew);
        if (!ok) refuse("rights", `only ${typeof ew === "string" && ew.startsWith("tag:") ? ew : whoWords(ew)} may use ${a.id}`, "ask someone who can");
      }
      return { eventOnly: true, action: "use" };
    }
    if (e.c.teleporter && (e.c.teleporter.on ?? "use") === "use") {
      const tw = e.c.teleporter.who;
      if (tw !== undefined && !actorMeetsWho(ctx.st, ctx.w?.play, ctx.asker ?? ctx.actor, tw)) {
        refuse("rights", `only ${typeof tw === "string" && tw.startsWith("tag:") ? tw : whoWords(tw)} may use ${a.id}`, "ask someone who can");
      }
      return { teleporter: true, action: "use" };
    }
    if (e.c.link && (e.c.link.on ?? "use") === "use") {
      return { link: true, doorCard: buildDoorCard(ctx.st, a.id), action: "use" };
    }
    refuse("no-action", `${a.id} has nothing to use: it offers no actions`, "look shows what a thing offers; a builder gives it reactions, or a seat (a socket child carrying a station)");
  }
  if (a.action != null && !offers.includes(a.action)) {
    const ruleUse = findRuleUseClause(ctx.st, a.id, a.action);
    if (ruleUse) {
      if (ruleUse.who !== undefined) {
        const whoActor = ctx.asker ?? ctx.actor;
        const ok = typeof ruleUse.who === "string" && ruleUse.who.startsWith("tag:")
          ? matchesWho(ruleUse.who, roleOf(ctx.st, whoActor), getTrustedTagsFor(ctx.w, ctx.st, whoActor, a.id))
          : admits(ctx.st, whoActor, ruleUse.who);
        if (!ok) refuse("rights", `only ${typeof ruleUse.who === "string" && ruleUse.who.startsWith("tag:") ? ruleUse.who : whoWords(ruleUse.who)} may use ${a.id}`, "ask someone who can");
      }
      return { eventOnly: true, action: a.action };
    }
  }
  if (a.action === "use" && !offers.includes("use") && Array.isArray(e.c.events?.on) && e.c.events.on.includes("use")) {
    const ew = e.c.events.who;
    if (ew !== undefined) {
      const whoActor = ctx.asker ?? ctx.actor;
      const ok = typeof ew === "string" && ew.startsWith("tag:")
        ? matchesWho(ew, roleOf(ctx.st, whoActor), getPersonTags(ctx.w?.play, whoActor))
        : admits(ctx.st, whoActor, ew);
      if (!ok) refuse("rights", `only ${typeof ew === "string" && ew.startsWith("tag:") ? ew : whoWords(ew)} may use ${a.id}`, "ask someone who can");
    }
    return { eventOnly: true, action: "use" };
  }
  const mine = a.action == null ? offersFor(ctx.st, a.id, ctx.actor).canDo.filter((x) => told().includes(x)) : offers;
  if (a.action == null && mine.length > 1) refuse("no-action", `${a.id} offers ${mine.length} things to do: say which`, `it offers: ${mine.join(", ")} (use {id: '${a.id}', action: '${mine[0]}'})`, { offers: mine });
  const action = a.action ?? mine[0] ?? told()[0];
  ctx.action = action;
  if (!offers.includes(action)) refuse("no-action", `${a.id} doesn't '${action}'`, `it offers: ${told().join(", ") || "nothing"}`, { didYouMean: guess(action, told()) });
  const socks = bodySockets(ctx.st, a.id).filter((x) => x.body.action === action);
  if (socks.length && !e.c.reactions?.[action]) {
    const may = (x) => !x.body.who || admits(ctx.st, ctx.asker ?? ctx.actor, x.body.who);
    const socket = a.args?.socket;
    if (socket != null) { const named = socks.find((x) => x.slot === socket);
      if (!named) refuse("no-action", `${a.id} has no '${action}' socket called '${socket}'`, `its ${action} sockets: ${socks.map((x) => x.slot).join(", ")}`, { didYouMean: guess(String(socket), socks.map((x) => x.slot)) });
      if (!may(named)) refuse("rights", `only ${whoWords(named.body.who)} may ${action} ${a.id} (${socket})`, "ask someone who can"); }
    const ok = socks.filter(may);
    if (!ok.length) refuse("rights", `only ${whoWords(socks[0].body.who)} may ${action} ${a.id}`, "ask someone who can");
    const taken = (x) => (ctx.w ? occupantOn(ctx.w, ctx.st, x.id, ctx.actor) : null);
    const pick = socket != null ? ok.find((x) => x.slot === socket) : ok.find((x) => !taken(x)) ?? ok[0];
    { const t = taken(pick); if (t) refuse("occupied", `${t.who ? said(t.who) : idSaid(t.thing)} ${t.who ? "sits" : "is"} in ${pick.host}'s ${pick.slot}${socket == null && ok.length > 1 ? `, and its other ${action} sockets are taken too` : ""}`, "one body per socket: wait till it's free, or pick another (args: {socket})", t.who ? { by: t.who } : { thing: t.thing }); }
    let near = false;
    if (ctx.w) { const me = ctx.w.presence.bodies?.[ctx.actor], cur = occupantOf(ctx.w, ctx.st, ctx.actor);
      const from = cur && ctx.st.entities[cur.to] ? worldT(ctx.st, cur.to).pos : Array.isArray(me?.at) ? me.at : null;
      if (from) { const sp = worldT(ctx.st, pick.id).pos;
        if (!inOccupyReach(from, sp, OCCUPY_REACH.lag)) refuse("out-of-reach", `${pick.host}'s ${pick.slot} is ${r3(Math.hypot(sp[0] - from[0], sp[2] - from[2]))} m from you${Math.abs(sp[1] - from[1]) > 1 ? `, ${r3(sp[1] - from[1])} m up` : ""}; a seat is within ${OCCUPY_REACH.r} m to sit on`, `walk up to it first (move {to: '${pick.host}'})`);
        near = true; } }
    const { clip, ...body } = pick.body;
    return { presence: true, near, attach: { to: pick.id, host: pick.host, socket: pick.slot, ...body }, note: `you ${action} on ${pick.host} (${pick.slot}): presence — your frames carry it; nothing recorded${body.leaveBy === "script" ? " (this seat lets you go only when a script does)" : ""}` };
  }
  const h = handlerOf(e, action);
  if (h?.who && !admits(ctx.st, ctx.asker ?? ctx.actor, h.who)) refuse("rights", `only ${whoWords(h.who)} may ${action} ${a.id}`, "ask someone who can");
  if (h?.kind === "script") return { script: h.script, action };
  if (h?.kind === "reset") {
    reactionCap(ctx, a.id, "transform", action); ctx.refs.add(a.id);
    const ops = [], sent = [], skipped = []; let atHome = 0;
    for (const t of h.targets) { const te = ctx.st.entities[t];
      if (!te) { skipped.push({ id: t, why: "it isn't here any more" }); continue; }
      const home = te.c.home;
      if (!home) { skipped.push({ id: t, why: "it has no home" }); continue; }
      if ([t, ...ancestors(ctx.st, t)].some((k) => lockedC(ctx.st.entities[k]?.c))) { skipped.push({ id: t, why: "it is locked" }); continue; }
      const hp = home.parent; if (hp && !ctx.st.entities[hp.to]) { skipped.push({ id: t, why: `its home parent ${hp.to} is gone` }); continue; }
      { const sf = ctx.w.sim(), b = sf.sim?.bodies[t]; if (sf.launched[t] && b && !b.resting) { skipped.push({ id: t, why: "it is in flight; press again once it lands" }); continue; } }
      if (sameHome(ctx.st, t, home) && !ctx.w.presence.holds[t] && vec3s(te.c.transform?.scale).every((x, i) => Math.abs(x - homeScale(ctx.st, t, home)[i]) < 1e-4)) { atHome++; continue; }
      ops.push(...(hp ? [setOp(t, "parent", { ...hp })] : te.c.parent ? [delOp(t, "parent")] : []),
        setOp(t, "transform", unitTransform({ pos: home.pos.slice(), q: (home.q ?? [0, 0, 0, 1]).slice(), scale: homeScale(ctx.st, t, home) })));
      sent.push(t); ctx.refs.add(t); }
    ctx.cap = { ...ctx.cap, ids: [a.id, ...sent], comps: ["transform", "parent"] };
    // why a target was skipped (no home, locked, its home parent gone) is how the world is made: a reader without
    // inspect is told what moved, or the one line
    if (skipped.length && !CTX.seen) ctx.notes.push(...skipped.map((x) => ({ ...x, reset: "skipped" })));
    if (!ops.length && CTX.seen) cantRun(a.id, action);
    if (!ops.length) { const list = skipped.map((x) => `${idSaid(x.id)} (${x.why})`).join(", ");
      if (!skipped.length && !atHome) refuse("nothing-to-reset", `${a.id}'s '${action}' names no targets, so there is nothing to send home`, "someone who may edit it can give it targets (set its reactions); pressing again won't change that");
      if (!skipped.length) refuse("nothing-to-reset", `everything is already home (${atHome === 1 ? "its 1 target" : `all ${atHome} targets`})`, "there is nothing to send home: pressing again won't change that until one of them is moved");
      refuse("nothing-to-reset", `nothing was reset: skipped ${list}${atHome ? `; the rest ${atHome === 1 ? "is" : "are"} already home` : ""}`, "each skip says why; press again once that has changed"); }
    return ops;
  }
  if (h?.kind === "impulse") {
    if (e.c.motion && e.c.motion.type !== "pendulum") refuse("not-pushable", `${a.id} moves by '${e.c.motion.type}', which a push doesn't change`, "an impulse swings a pendulum (motion {type: 'pendulum'})");
    const mo = { ...(e.c.motion?.type === "pendulum" ? e.c.motion : PENDULUM) }; delete mo.pivot;
    if (!pivotOf(ctx.st, a.id)) refuse("no-pivot", `${a.id} swings but hangs from nothing above it`, `hang it first: place {id: '${a.id}', hang: <frame>}`);
    const raw = a.args?.impulse ?? qrot(worldT(ctx.st, a.id).q, [0, 0, h.strength ?? 0.5]);
    const fwd = qrot(worldT(ctx.st, a.id).q, [0, 0, 1]); const along = raw[0] * fwd[0] + raw[1] * fwd[1] + raw[2] * fwd[2];
    const mag = Math.hypot(...raw);
    if (mag > 0 && Math.abs(along) < 0.3 * mag) refuse("sideways", `${a.id} swings front-to-back; that push is mostly sideways`, `push along its front ${JSON.stringify(fwd.map(r3))} (or the opposite)`);
    const now = ctx.w.now(), w0 = (2 * Math.PI) / (mo.period ?? 3.5), damp = mo.damp ?? 0;
    const t = mo.t0 != null ? Math.max(0, (now - mo.t0) / 1000) : 0;
    const a0 = (mo.amp ?? 0) * Math.exp(-damp * t), ph = w0 * t + (mo.phase ?? 0);
    const pv = pivotOf(ctx.st, a.id), sc = worldT(ctx.st, a.id).scale, bob = bobOf(ctx.st, a.id);
    const L = Math.max(0.2, Math.hypot(...[0, 1, 2].map((i) => (pv[i] - bob[i]) * sc[i])));
    const dw = a.args?.impulse == null && typeof h.angular === "number" ? h.angular : along / L;
    const th = a0 * Math.cos(ph), vel = -a0 * w0 * Math.sin(ph) + dw;
    const amp = Math.min(mo.maxAmp ?? ABSENT_MAX_AMP, Math.hypot(th, vel / w0)), phase = Math.atan2(-(vel / w0), th);
    reactionCap(ctx, a.id, "motion", action);
    ctx.refs.add(a.id); return [setOp(a.id, "motion", { ...mo, amp: r3(amp), phase: r3(phase), t0: now })];
  }
  if ((h?.kind === "set" && h.field !== undefined) || (h?.kind === "toggle" && toggleOf(h).field !== undefined)) { const comp = h.kind === "set" ? h.component : toggleOf(h).comp;
    if (!(e.c[comp] && typeof e.c[comp] === "object" && !Array.isArray(e.c[comp]))) refuse("no-handler", `${a.id} has no ${comp} any more, so '${action}' has nothing to change`, "someone who may edit it can add it back, or set its reactions again"); }
  if (h?.kind === "set") { const comp = h.component; reactionCap(ctx, a.id, comp, action); ctx.refs.add(a.id);
    const v = h.field === undefined ? h.value : { ...objOf(e.c[comp]), [h.field]: h.value };
    return [setOp(a.id, comp, comp === "transform" ? unitTransform(v) : v)]; }
  if (h?.kind === "play") { const cur = e.c.sound;
    if (!cur || typeof cur !== "object" || Array.isArray(cur)) refuse("no-sound", `${a.id} has no sound to play`, `give it one: set {id: '${a.id}', component: 'sound', value: {src}}`);
    reactionCap(ctx, a.id, "sound", action); ctx.refs.add(a.id);
    const { t0, ...rest } = cur; return [setOp(a.id, "sound", { ...rest, playing: true })]; }
  if (h?.kind === "toggle") {
    const { comp, field } = toggleOf(h); ctx.refs.add(a.id);
    if (barredBy(e, h)) refuse("barred", `${a.id} is ${h.unless}`, h.fix ?? (h === IMPLICIT_OPEN ? unlockFix(e, a.id) : `someone who may use it can 'use' another of its actions first`));
    reactionCap(ctx, a.id, comp, action);
    return [setOp(a.id, comp, field === undefined ? !e.c[comp] : { ...objOf(e.c[comp]), [field]: !objOf(e.c[comp])[field] })];
  }
  refuse("no-handler", `${a.id} declares '${action}' but its handler kind isn't one this engine runs`, `handler kinds: ${Object.keys(COMPONENTS.reactions.handlers).join(", ")} (schema {component: 'reactions'})`);
}
const objOf = (v) => (v && typeof v === "object" && !Array.isArray(v) && v !== REDACTED ? v : {});
const barredBy = (e, h) => !!h?.unless && objOf(e.c[toggleOf(h).comp])[h.unless] === true;
const bodySockets = (st, id) => { const e = st.entities[id]; const host = isSocketC(e?.c) ? e.c.parent?.to : id;
  return socketsOf(st, host).filter((x) => (host === id || x.id === id) && !unseen(x.id)).map((x) => ({ ...x, slot: x.name, body: bodyOf(x.station) })).filter((x) => x.body); };
const IMPLICIT_OPEN = Object.freeze({ kind: "toggle", component: "openable", field: "open", unless: "locked" });
function unlockFix(e, id) {
  const q = (x) => JSON.stringify(String(x));
  const unlocks = (h) => (h?.kind === "toggle" && toggleOf(h).comp === "openable" && toggleOf(h).field === "locked" && !barredBy(e, h))
    || (h?.kind === "set" && h.component === "openable" && (h.field === "locked" ? h.value !== true
      : h.field === undefined && !!h.value && typeof h.value === "object" && !Array.isArray(h.value) && h.value.locked !== true));
  // a hint: false key, to a reader without inspect, is a key the door doesn't have (perceive.js reactionsSeen)
  const keys = Object.entries(e.c.reactions ?? {}).filter(([, h]) => unlocks(h) && !(CTX.seen && h.hint === false)), setsOpen = keys.some(([, h]) => h.kind === "set" && h.field === undefined);
  const may = (h) => { const w = h.who ? whoWords(h.who) : "anyone"; return w === "anyone" ? "" : ` (only ${w} may)`; };
  const first = keys.length ? keys.map(([k, h]) => `use {id: ${q(id)}, action: ${q(k)}} unlocks it${may(h)}`).join("; or ")
    : `someone who may edit it can unlock it: set {id: ${q(id)}, component: "openable", value: {locked: false}, merge: true}`;
  return `${first}; then "open" ${setsOpen ? "opens or shuts" : objOf(e.c.openable).open === true ? "shuts" : "opens"} it. "open" won't change it while it's locked`;
}
function handlerOf(e, action) { return e?.c.reactions?.[action] ?? (action === "open" && implicitOpens(e) ? IMPLICIT_OPEN : undefined); }
function actionsOf(st, id) {
  const e = st.entities[id];
  return [...new Set([...Object.keys(e?.c.reactions ?? {}), ...(implicitOpens(e) ? ["open"] : []), ...bodySockets(st, id).map((x) => x.body.action)])];
}
function offersFor(st, id, actor) {
  const e = st.entities[id]; const can = [], notForYou = [];
  for (const act of actionsOf(st, id)) { const h = handlerOf(e, act);
    const socks = h ? [] : bodySockets(st, id).filter((x) => x.body.action === act);
    const may = (who) => !who || admits(st, actor, who);
    const who = h ? h.who : socks.length && !socks.some((x) => may(x.body.who)) ? socks[0].body.who : undefined;
    if (who && !may(who)) notForYou.push({ action: act, why: `only ${whoWords(who)}` });
    else if (h?.kind === "toggle" && barredBy(e, h)) notForYou.push({ action: act, why: `it is ${h.unless}` });
    else can.push(act); }
  return { canDo: can, ...(notForYou.length ? { notForYou } : {}) };
}

const USE_VERBS = {
  use(w, actor, a) {
    const hold = w.presence.holds[a.id]; let held = null; const sent = a;
    const P = (w.presence.pressed ??= {}); const lateUp = a.args?.phase === "up" && P[a.id]?.by === actor && hold?.by !== actor;
    const holding = hold?.by === actor || lateUp;
    if (a.args?.held === true && !holding) refuse("not-holding", `you aren't holding ${a.id}`, `grab {id: '${a.id}'} first, or leave held out`);
    if (holding) {
      const g = grabOf(w.state().entities[a.id]?.c); const phase = a.args?.phase === "up" ? "up" : "down";
      held = { held: true, hand: (lateUp ? P[a.id].hand : hold.hand) ?? "right", phase };
      if (!a.dry) { if (phase === "down") P[a.id] = { by: actor, hand: held.hand }; else delete P[a.id]; w.presenceDirty = true; }
      if (a.action === undefined && g?.use) { const action = phase === "up" ? g.use.up : g.use.down;
        if (!action) return { ok: true, recorded: false, held, note: `${a.id} does nothing on use ${phase} (its grabbable.use names no ${phase})` };
        a = { ...a, action }; }
    }
    const rawId = CTX.rawId ?? a.id;
    const hit = validateUseHit(w.state(), rawId, a.args);
    const hitFields = { ...(rawId !== a.id ? { part: rawId } : {}), ...hit };
    const probe = buildUse({ st: w.state(), actor, w, notes: [], refs: new Set() }, a);
    if (probe.teleporter) {
      const res = fireTeleporter(w, actor, a.id, { now: w.now(), checkWho: false, dry: !!a.dry });
      if (!res.ok) {
        if (res.latched) return { ok: true, recorded: false, note: res.reason };
        refuse(res.code ?? "no-target", res.reason, "set teleporter.to or teleporter.place to a valid destination");
      }
      return { ok: true, recorded: false, ...(a.dry ? { dry: true } : {}), teleport: res.teleport };
    }
    if (probe.link) {
      return { ok: true, recorded: false, ...(a.dry ? { dry: true } : {}), doorCard: probe.doorCard };
    }
    if (probe.eventOnly) {
      if (!a.dry) {
        rateCheck(w, actor);
        w.emitEvent?.({
          event: "use",
          from: a.id,
          thing: a.id,
          by: actor,
          data: { action: probe.action, ...hitFields, ...(held ? { held: true, hand: held.hand, phase: held.phase } : {}) },
          ts: w.now(),
        });
      }
      return { ok: true, recorded: false, ...(a.dry ? { dry: true } : {}), action: probe.action, ...(Object.keys(hit).length ? { hit } : {}) };
    }
    if (probe.presence) {
      if (probe.attach?.to && !a.dry) setOccupant(w, actor, probe.attach.to, probe.near);
      if (probe.attach?.to && !a.dry) {
        w.emitEvent?.({
          event: "sit",
          from: probe.attach.host ?? a.id,
          thing: probe.attach.host ?? a.id,
          by: actor,
          data: { socket: probe.attach.socket, to: probe.attach.to, action: probe.attach.action },
          ts: w.now(),
        });
      }
      return { ok: true, recorded: false, ...(a.dry ? { dry: true } : {}), ...(probe.attach ? { attach: probe.attach } : {}), note: probe.note };
    }
    if (probe.script) {
      const key = `script:${probe.script}`; const v = w.state().entities[a.id].c[key];
      if (!v || typeof v !== "object") { const worldComp = w.state().entities["@world"]?.c ?? {};
        const old = Object.entries(worldComp).find(([k, b]) => k.startsWith("imported-behavior:") && (k === `imported-behavior:${probe.script}` || b?.attach === a.id));
        const lt = lastTouch(w, a.id, "reactions", { authored: true }); const ce = lt ? w.entries[w.entries[lt.seq]?.cause] : null;
        if (old || (isE(ce) && ce.kind === "request" && ce.verb === "imported"))
          refuse("no-runtime", `${a.id}'s '${probe.action}' runs the imported behaviour '${old ? old[0].slice("imported-behavior:".length) : probe.script}', carried by translation; the authority doesn't run the old script API`, `re-install it as script:${probe.script} on ${a.id} (docs/guide/SCRIPTS.md); scripts lists imported behaviours as needs-reinstall`);
        refuse("no-handler", `${a.id}'s '${probe.action}' runs ${key}, which isn't installed on it`, "scripts {id} lists what runs here"); }
      const ev = { on: "use", action: probe.action, ...(a.args !== undefined ? { args: a.args } : {}), ...(held ?? {}) };
      if (a.dry) return { ok: true, dry: true, script: activate(w, a.id, probe.script, { ...ev, by: actor, dry: true, requester: actor }) };
      rateCheck(w, actor); const act = w.append(requestOf(w, actor, "use", sent, { runs: key, ...(held ? { held, action: probe.action } : {}) }));
      const script = activate(w, a.id, probe.script, { ...ev, by: actor, seq: act, cause: act }), world = worldHears(w, a.id, probe.action, actor, act, a.args, held, probe.script);
      w.emitEvent?.({
        event: "use",
        from: a.id,
        thing: a.id,
        by: actor,
        data: { action: probe.action, ...hitFields, ...(held ? { held: true, hand: held.hand, phase: held.phase } : {}) },
        ts: w.now(),
      });
      return { ok: true, act, recorded: true, ...(held ? { held } : {}), script, ...(world.length ? { world } : {}) };
    }
    let action = a.action;
    const r = commit(w, actor, "use", sent, (ctx) => { const ops = buildUse(ctx, a); action = ctx.action; if (held) ctx.requestExtra = { ...(ctx.requestExtra ?? {}), held, action: a.action }; return ops; });
    if (!r.ok || r.dry || r.act === undefined) return r;
    const world = worldHears(w, a.id, action, actor, r.act, a.args, held, null);
    w.emitEvent?.({
      event: "use",
      from: a.id,
      thing: a.id,
      by: actor,
      data: { action, ...hitFields, ...(held ? { held: true, hand: held.hand, phase: held.phase } : {}) },
      ts: w.now(),
    });
    return world.length ? { ...r, world } : r;
  },
};
function worldHears(w, id, action, by, act, args, held, ran) {
  const worldComp = w.state().entities["@world"]?.c ?? {}, out = [];
  for (const [k, v] of Object.entries(worldComp)) { const name = k.slice(7);
    if (!k.startsWith("script:") || !v || typeof v !== "object" || Array.isArray(v) || v === REDACTED || !(Array.isArray(v.on) && v.on.includes("use"))) continue;
    if (by === "script:@world" || (id === "@world" && name === ran)) continue;
    out.push(activate(w, "@world", name, { on: "use", id, action, ...(args !== undefined ? { args } : {}), ...(held ?? {}), by, seq: act, cause: act })); }
  return out;
}
/** What a script's world.use of `id` reaches in `st`: a part's use goes to its object, as a person's does (authority.js
 *  UP_TO_OBJECT). */
const useReach = (st, id) => (typeof id === "string" && st.entities[id] ? objectIn(st, id) : id);
/** Why a script's scope refuses its use `u` in `st`, or null: scope names what the use reaches, read where it acts. The
 *  one rule, asked before anything is written (scriptrun, on the state the act's own ops leave) and again as each use
 *  runs (scriptUse, after earlier uses in the same activation have acted) (scripts-check W1q, W1r). */
function useScopeWhy(cap, st, u) {
  const to = useReach(st, u.id); if (cap.ids.includes(to)) return null;
  return `${cap.key} on ${cap.id} may use only ${cap.ids.join(", ") || "nothing"}, not ${to}${to !== u.id ? ` (${u.id} is a part of it)` : ""}`;
}
function scriptUse(w, sid, sponsor, cause, u, cap) {
  const scope = useScopeWhy(cap, w.state(), u); u = { ...u, id: useReach(w.state(), u.id) };
  const actor = `script:${sid}`, req = { id: u.id, action: u.action, ...(u.args !== undefined ? { args: u.args } : {}) }, out = { id: u.id, action: u.action };
  try {
    if (scope) refuse("scope", scope, "a script's scope.ids names each object its world.use reaches");
    const probe = buildUse({ st: w.state(), actor, asker: sponsor, w, notes: [], refs: new Set() }, req);
    if (probe.presence) refuse("no-action", `a script can't take a seat: ${u.id}'s '${u.action}' seats a body`, "a seat is a person's presence");
    if (probe.script) { const key = `script:${probe.script}`; const v = w.state().entities[u.id].c[key];
      if (!v || typeof v !== "object") refuse("no-handler", `${u.id}'s '${probe.action}' runs ${key}, which isn't installed on it`, "scripts {id} lists what runs here");
      const act = w.append({ ...requestOf(w, actor, "use", req, { runs: key, sponsor }), cause });
      const script = activate(w, u.id, probe.script, { on: "use", action: probe.action, ...(u.args !== undefined ? { args: u.args } : {}), by: actor, seq: act, cause: act });
      worldHears(w, u.id, probe.action, actor, act, u.args, null, probe.script); return { ...out, status: "ran", act, script }; }
    let action = u.action;
    const r = commit(w, actor, "use", req, (ctx) => { ctx.asker = sponsor; ctx.cause = cause; const ops = buildUse(ctx, req); action = ctx.action; ctx.requestExtra = { ...(ctx.requestExtra ?? {}), sponsor }; return ops; });
    worldHears(w, u.id, action, actor, r.act, u.args, null, null); return { ...out, status: "ran", act: r.act };
  } catch (e) { if (!(e instanceof Refusal)) throw e; return { ...out, status: "refused", code: e.code, why: e.reason }; }
}
export { USE_VERBS, actionsOf, offersFor, pivotOf, reactionCap, scriptUse, toggleOf, useScopeWhy };
