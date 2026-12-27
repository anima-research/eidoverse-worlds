import { TRACK, volumeFactor, bodyScale, tokensAfter } from "../../mover.js";
import { VOLUME_MODES, physicsVolumesOf, speedFactorAt } from "../../zone.js";
import { atASpawn, spawnsOf, fallBackOf, FELL } from "../../spawn.js";
import { DEFAULT_WHO, grabOf, offsetOk, fitsSocket } from "../../grab.js";
import { livePoses, ENGINES, carried, offChain } from "../sim-layer.js";
import { REACH, HAND_Y, MAX_HELD, KICK, BLAST, KILL_MARGIN, bodyRangeOf } from "../phys-const.js";
import { blastArgs, falloff } from "../../blast.js";
import { r3, noNeg0 } from "../round.js";
import { unitTransform } from "../component-spec.js";
import { UP, CTX } from "./ctx.js";
import * as C from "../consent.js";
import { Refusal, idSaid, refuse, said, unseen } from "./refuse.js";
import { delOp, lockedC, scratch, setOp } from "./storage.js";
import { ancestors, descendants, localFrom, qYaw, worldT } from "./math.js";
import { familyOf, groundOf, groundReady, hitsIx, near, supportBelow, supportUnder, objectAabb, objectSurfsIx } from "./spatial.js";
import { objectIn } from "../objects.js";
import { admits, lastSetterOf, lockStrength, may, roleOf, wcOf, youHold } from "./rights.js";
import { whoWords } from "../roles.js";
import { BODY_VERBS, bodyGate, farFrom, forgetReaches, noteBlastRefusals } from "./body-consent.js";
import { thingSaid } from "./blueprints.js";
import { heldEvent } from "./script-run.js";
import { clearOccupant, leftOccupied, occupiedRefuse, occupantOf, vacateAt } from "./occupants.js";
import { endDrivesBy } from "./drive.js";
import { arrivalBox, body, dist, facingOf, gripPoint, gripOf, heldQ, pathBlocked, refuseForeign, shearFree, sizeOf, solidAt } from "./physics.js";
import { fliesIn, flyingWorld, gripHow, launch, recentRests, releasePos, returnHome, returnPlan, secondGrip, shaped, shoveGate, snapTarget, socketTaken } from "./manipulate.js";
import { isSocketC, socketPoint } from "./sockets.js";
import { unwearAllForActor } from "../../wear.js";
import { releaseLeversForActor } from "../../lever.js";
import { releaseNotesForActor } from "../../instrument.js";
import * as R from "../roles.js";
const PHYSICS = new WeakMap();
const physicsOf = (st) => { let a = PHYSICS.get(st.entities); if (!a) PHYSICS.set(st.entities, (a = physicsVolumesOf(st))); return a; };
const unlockFix = (w, st, k) => { const by = lastSetterOf(w, k, "lock");
  return `${R.lockWord(lockStrength(w, st, k), wcOf(st))}${by && !by.deleted ? ` (it was locked by ${said(by.by)})` : ""} can unlock it first: delete {id: '${k}', component: 'lock'}`; };
/** put {id, to, socket?}: the one socket of to it goes into (the free fitting one nearest your hand, within reach), or a refusal naming why. */
function aimAt(w, st, id, g, a, hand) {
  if (typeof a.to !== "string" || !a.to) refuse("shape", "put's to is the thing whose socket it goes into (an id)", "put {id, to, socket?}");
  if (a.socket !== undefined && (typeof a.socket !== "string" || !a.socket)) refuse("shape", "put's socket is a socket's name on to", "put {id, to, socket}");
  const E = st.entities; if (!E[a.to]) refuse("not-found", `there's no ${a.to} here`, "look lists what's here");
  if (a.to === "@world") refuse("shape", "@world has no sockets", "put it into a thing's socket: put {id, to: <a thing>}");
  const sock = (k) => ({ id: k, name: E[k].c.socket.name, sock: E[k].c.socket, host: E[k].c.parent?.to });
  const own = isSocketC(E[a.to].c) ? sock(a.to) : null; const host = own ? own.host : a.to;
  const all = Object.keys(E).filter((k) => isSocketC(E[k].c) && E[k].c.parent?.to === host && !unseen(k)).map(sock);   // a socket the asker can't perceive isn't there
  const mine = own ? (a.socket === undefined || a.socket === own.name ? [own] : []) : all.filter((x) => a.socket === undefined || x.name === a.socket);
  if (!mine.length) refuse("not-found", `${host} has no socket${a.socket !== undefined ? ` called "${a.socket}"` : ""}`, all.length ? `its sockets: ${all.map((x) => x.name).join(", ")}` : "a builder can add one: a child with socket {name, accepts}");
  if (new Set([id, ...descendants(st, id)]).has(host)) refuse("shape", `${host} is ${id} or hangs under it: a thing can't go into its own socket`, "");
  const live = mine.filter((x) => !offChain(st, x.id)); if (!live.length) refuse("disabled", `${offChain(st, mine[0].id)} is switched off`, "");
  const fit = live.filter((x) => fitsSocket(g, x.sock));
  if (!fit.length) refuse("doesnt-fit", `${id} doesn't fit ${host}'s ${live.length > 1 ? "sockets" : `${live[0].name} socket`}: ${!g?.fits?.length ? `${id}'s grabbable.fits names nothing` : `its fits (${g.fits.join(", ")}) share no word with ${live.map((y) => `${y.name}'s accepts (${Array.isArray(y.sock.accepts) ? y.sock.accepts.join(", ") : "none"})`).join(", ")}`}`,
    "a socket takes a thing when its accepts and the thing's grabbable.fits share a keyword");
  const looked = fit.map((x) => ({ x, no: socketTaken(st, id, x, w), d: dist(hand, socketPoint(st, x)) }));
  const free = looked.filter((y) => !y.no).sort((p, q) => p.d - q.d);
  if (free.length) { if (free[0].d > REACH) refuse("out-of-reach", `${host}'s ${free[0].x.name} socket is ${r3(free[0].d)} m from your hand; you can reach ${REACH} m`, "move closer first");
    return { ...free[0].x, where: { to: free[0].x.id } }; }
  const why = looked.map((y) => `${y.x.name}: ${y.no.why}`).join("; ");
  const socketLockedAll = looked.every((y) => y.no.code === "socket-locked");
  if (socketLockedAll) refuse("socket-locked", `${host}'s ${looked.length > 1 ? "sockets that fit are" : `${looked[0].x.name} socket is`} locked (${why})`, "unlock the socket (socket.locked: false) before putting things in it");
  const lockedAll = looked.every((y) => y.no.code === "locked");   // all locked: unlocking is the way in; else something must come out
  if (lockedAll) refuse("locked", `${host}'s ${looked.length > 1 ? "sockets that fit are" : `${looked[0].x.name} socket is`} locked (${why})`, unlockFix(w, st, looked[0].no.lock), { lock: looked[0].no.lock });
  refuse("occupied", `${host}'s ${looked.length > 1 ? "sockets that fit are all taken" : `${looked[0].x.name} socket is taken`} (${why})`, "take out what's there first, or pick another socket");
}
const requestEntry = (...a) => UP.requestEntry(...a);
const requestOf = (...a) => UP.requestOf(...a);
const admit = (...a) => UP.admit(...a);
const boundsOf = (...a) => UP.boundsOf(...a);
const changeEntry = (...a) => UP.changeEntry(...a);
const guess = (...a) => UP.guess(...a);
const guessEntity = (...a) => UP.guessEntity(...a);
const refuseSocket = (...a) => UP.refuseSocket(...a);
const offRefuse = (...a) => UP.offRefuse(...a);
const outsideWorld = (...a) => UP.outsideWorld(...a);
const rateCheck = (...a) => UP.rateCheck(...a);
const request = (...a) => UP.request(...a);
const warnings = (...a) => UP.warnings(...a);
function returnHeld(w, actor, id, why, how, seq) {
  const st = w.state(); const t = st.entities["@world"]?.c["physics-engine"] ? st.entities[id]?.c.transform : null; let back;
  if (t) { const p = admit(w, st, { actor: "system", cap: { kind: "system", ids: [id], comps: ["transform"] } }, [setOp(id, "transform", t)]);
    back = w.append(requestEntry(w, "system", "return-held", { id, holder: actor, why })); changeEntry(w, p, back); }
  delete w.presence.holds[id];
  const act = seq ?? back;
  if (st.entities[id]) heldEvent(w, "release", id, { by: actor, how, ...(act !== undefined ? { seq: act } : {}) });
}

/** How many people's last places a world keeps (the longest gone go first), and how far from it they may come back: the
 *  page's own memory of the spot runs a little ahead of the last move it reported. */
const LEFT = { max: 512, near: 2 };
/** Does `actor` arrive where they last left (`leave` kept it, from the authority's own track and never from the client's
 *  word), with nothing solid between the two? Then it's no way past a locked room or an arrival place. */
const whereLeft = (w, st, actor, to, size) => { const at = w.presence.left?.[actor];
  return !!at && dist(at, to) <= LEFT.near && !pathBlocked(w, st, at, to, size); };
const EMBODIED_VERBS = {
  move(w, actor, a) {
    if (!Array.isArray(a.to) || a.to.length !== 3 || a.to.some((n) => !Number.isFinite(n))) refuse("shape", "move needs to: [x, y, z]", "");
    let st = w.state(); const B = boundsOf(st);
    if (B && outsideWorld(B, a.to)) refuse("out-of-bounds", `[${a.to.join(", ")}] is outside this world (x ${B.min[0]}…${B.max[0]}, up to y ${B.max[1]}, z ${B.min[2]}…${B.max[2]})`, "pick a spot inside the bounds");
    let me = w.presence.bodies[actor]; const to = a.to.slice();
    const now = w.pace ? w.pace() : w.now();
    const size = sizeOf(a, me?.size);
    const fell = a.reason !== undefined;
    if (fell && (a.reason !== FELL || a.teleport !== true)) refuse("shape", `move's reason is '${FELL}', with teleport: true (a body that fell below the world's bounds, sent back to an arrival place)`, `move {to: <a spawn>, teleport: true, reason: '${FELL}'}`);
    if (fell && !B) refuse("out-of-bounds", "this world has no bounds to fall out of", "teleport without a reason");
    if (fell && B && !(me && me.at[1] < B.min[1] - KILL_MARGIN + TRACK.cap)) refuse("doesnt-apply", me ? `your body was last at y ${r3(me.at[1])}, which isn't below this world's kill line (y ${B.min[1] - KILL_MARGIN}, ${KILL_MARGIN} m under its bounds): it hasn't fallen out` : "your body isn't in the world yet: it has nowhere to have fallen from",
      "arrive or teleport without a reason; below-bounds is for a body that fell under the kill line (@world.bounds.min.y − KILL_MARGIN)");
    if (fell && occupantOf(w, st, actor)) refuse("doesnt-apply", "a seated body rides its seat: it doesn't fall out of the world", "stand up first");
    const home = fell ? fallBackOf(st) : null, back = !!home && home.id === null && dist(home.pos, to) <= home.radius;
    if (fell && !back && !atASpawn(st, to)) refuse("spawn", `a body that fell is sent back to an arrival place: [${to.join(", ")}] isn't within one`, `arrive at one of: ${spawnsOf(st).map((s) => `[${s.pos.join(", ")}] (${idSaid(s.id)})`).join("; ") || "(none)"}`);
    if (!me || a.teleport === true) {
      const mine = Object.entries(w.presence.holds).filter(([, h]) => h.by === actor).map(([id]) => id);
      if (mine.length && !fell) refuse("holding", `you're holding ${mine.join(", ")}; a teleport can't carry things`, "put it down (or walk it there) first", { at: me?.at });
      const inSolid = solidAt(w, st, to, new Set(), null, arrivalBox(st, to, size)); if (inSolid) refuse("solid", `[${to.join(", ")}] is inside ${idSaid(inSolid)}`, "arrive somewhere a body fits", { at: me?.at });
      if (!may(st, actor, "build") && !back && !atASpawn(st, to) && !(!me && whereLeft(w, st, actor, to, size))) { const all = spawnsOf(st);
        refuse("spawn", `this world's arrivals are within ${all.map((s) => `${s.radius} m of [${s.pos.join(", ")}]`).join(" or ")}`, "arrive there, then walk", { at: me?.at }); }
      rateCheck(w, actor);
      const act = me ? w.append(requestOf(w, actor, "move", { teleport: true, ...(fell ? { reason: FELL } : {}) })) : undefined;
      if (fell) for (const id of mine) returnHeld(w, actor, id, FELL, "fell", act);
      w.presence.bodies[actor] = { at: to, ts: now, tokens: TRACK.cap, ...(size ? { size } : {}) }; leftOccupied(w, st, actor, to); w.savePresence();
      return { ok: true, at: to, ...(act !== undefined ? { recorded: true, act } : {}) };
    }
    { if (occupantOf(w, st, actor)) { endDrivesBy(w, st, actor); st = w.state(); } }
    { const sat = occupantOf(w, st, actor); if (sat && vacateAt(w, st, actor, sat.to)) me = w.presence.bodies[actor]; if (w.presence.occupants?.[actor]) clearOccupant(w, actor); }
    const fac = (p) => Math.max(...VOLUME_MODES.map((m) => volumeFactor(speedFactorAt(physicsOf(st), p, m))));
    const k = Math.max(fac(me.at), fac(to)) * bodyScale(size?.scale);
    const d = dist(me.at, to); const tokens = tokensAfter(me.tokens, now - (me.ts ?? now), k);
    if (d > tokens + 1e-9) refuse("too-fast", `that's ${r3(d)} m; right now your body can cover ${r3(tokens)} m (${r3(TRACK.speed * Math.max(1, k))} m/s, ${r3(TRACK.cap * Math.max(1, k))} m at most in one go)`, "walk there in steps, or move {to, teleport: true} (an act on the record; not while holding anything)", { at: me.at });
    const block = pathBlocked(w, st, me.at, to, size);
    if (block?.ground) refuse("solid", block.reason, "walk around it: a gentler slope, or out of the water where the bank is lower", { at: me.at, blocker: "ground" });
    if (block) refuse("solid", `${thingSaid(st, block)} is in the way`, "walk around it (or through a door someone opens)", { at: me.at, ...(unseen(block) ? {} : { blocker: block }) });
    const prev = me.at; w.presence.bodies[actor] = { ...me, at: to, ts: now, tokens: tokens - d }; if (size) w.presence.bodies[actor].size = size; else delete w.presence.bodies[actor].size; leftOccupied(w, st, actor, to);
    const carrying = [];
    for (const [id, h] of Object.entries(w.presence.holds)) if (h.by === actor) { h.pose.pos = h.pose.pos.map((n, i) => n + to[i] - prev[i]); carrying.push(id); }
    w.savePresence();
    return { ok: true, recorded: false, at: to, ...(carrying.length ? { carrying } : {}) };
  },
  grab(w, actor, a) {
    if (typeof a.id === "string" && a.id.startsWith("body:")) return BODY_VERBS.body(w, actor, { to: a.id, kind: "drag" });
    const me = body(w, actor); const sf = w.sim(); const st = w.state(); const e = st.entities[a.id];
    if (!e) refuse("not-found", `no '${a.id}'`, "look lists what's here", { didYouMean: guessEntity(a.id, st) });
    refuseSocket(st, a.id, "picked up"); offRefuse(st, a.id, "picked up");
    const held = w.presence.holds[a.id];
    if (a.hand !== undefined && !["left", "right"].includes(a.hand)) refuse("shape", "hand is left or right", "");
    if (a.offset !== undefined && !offsetOk(a.offset)) refuse("shape", "offset is {pos: [x, y, z] (within 2 m), q: [x, y, z, w]}: where it sits in your hand", "a VR hand sends where it took hold");
    if (held?.by === actor) return secondGrip(w, actor, a, held, e);
    const g = grabOf(e.c);
    if (!g) refuse("not-grabbable", `${a.id} isn't something you can pick up`, `a builder can make it so: set {id: '${a.id}', component: 'grabbable', value: {}} (anyone may; {who: 'builder'} for builders only)`);
    if (!g.enabled) refuse("not-grabbable", `${a.id} can't be picked up now (its grabbable.enabled is false)`, "a builder can turn it back on: set {id, component: 'grabbable', value: {…, enabled: true}}");
    const need = g.who; const role = roleOf(st, actor); if (!admits(st, actor, need)) refuse("rights", `only ${whoWords(need)} may pick up ${a.id}`, `ask someone who can, or ask the owner to set ${g.source}.who: 'basic'`);
    if (held && !g.steal && !R.isOwner(role)) refuse("held", `${said(held.by)} is holding ${a.id}, and it can't be taken from a hand (grabbable.steal is false)`, "wait till they let go (an owner may take it)");
    for (const k of [a.id, ...ancestors(st, a.id)]) if (lockedC(st.entities[k]?.c)) refuse("locked", `${k === a.id ? `${a.id} is locked` : `${a.id} is attached to ${k}, which is locked`}, so it can't be picked up`, unlockFix(w, st, k), { lock: k });
    const parSock = e.c.parent?.to;
    if (parSock && isSocketC(st.entities[parSock]?.c) && (st.entities[parSock].c.socket.locked === true || w.play?.get?.(`${parSock}/socket.locked`)?.value === true)) {
      refuse("socket-locked", `${a.id} is in locked socket ${parSock} (${st.entities[parSock].c.socket.name})`, "unlock the socket (socket.locked: false) before grabbing it");
    }
    occupiedRefuse(w, st, a.id, actor, "picked up");
    { const mine = Object.keys(w.presence.holds).filter((k) => k !== a.id && w.presence.holds[k].by === actor);
      if (mine.length >= MAX_HELD) refuse("hold-limit", `you are already holding ${mine.length} things (${mine.join(", ")}), and ${MAX_HELD} is the most you can carry here`, `put one down first: put {id: '${mine.at(-1)}'}`); }
    const live = livePoses(sf)[a.id]; const t = worldT(st, a.id); const eb = sf.launched[a.id] ? sf.sim?.bodies[a.id] : null;
    const here = held ? held.pose.pos : live ? live.pos : eb ? eb.p : t.pos;
    const hp = gripPoint(me), bx = !held && !live && !eb ? objectAabb(st, a.id) : null;
    const reachPt = bx ? [0, 1, 2].map((i) => Math.min(bx.max[i], Math.max(bx.min[i], hp[i]))) : here;
    const d = dist(hp, reachPt); if (d > g.range) refuse("out-of-reach", `${a.id} is ${r3(d)} m from you; you can reach ${g.range} m`, `move {to: [${r3(here[0])}, ${me.at[1]}, ${r3(here[2])}]} (your feet stay on the floor; your hand reaches ${HAND_Y} m up) first`);
    const how = gripHow(a, g);
    const prev = w.presence.holds[a.id]; const notes = [];
    if (d > REACH) notes.push({ id: a.id, pulled: r3(d), why: `it was ${r3(d)} m away; its grabbable.range lets it fly to your hand` });
    if (prev && prev.by !== actor) notes.push({ id: a.id, takenFrom: prev.by, why: "the latest grab wins; they were told" });
    const fam = new Set([a.id, ...descendants(st, a.id)]);
    const over = new Set(); if (!live) for (const s of objectSurfsIx(st, a.id)) for (const k of near(st, [s.min[0], s.y - 0.02, s.min[1]], [s.max[0], Infinity, s.max[1]])) over.add(objectIn(st, k));   // the index files parts: what rests is their object
    const dependents = live ? [] : Object.keys(st.entities).filter((k) => { if (fam.has(k) || !over.has(k)) return false; const b = objectAabb(st, k);
      return b && !st.entities[k].c.parent && supportUnder(st, b, familyOf(st, k)).id === a.id; });
    const physW = !!st.entities["@world"]?.c["physics-engine"];
    if (physW && !live) for (const k of over) { const c = st.entities[k]?.c;
      if (!c || fam.has(k) || dependents.includes(k) || !c.parent || c.physics?.kind !== "dynamic" || w.presence.holds[k] || [k, ...ancestors(st, k)].some((x) => lockedC(st.entities[x]?.c))) continue;
      if (objectSurfsIx(st, a.id).some((s) => hitsIx(st, { min: [s.min[0], s.y - 0.01, s.min[1]], max: [s.max[0], s.y + 0.03, s.max[1]] }, k, 0))) dependents.push(k); }
    if (physW && !live && !g.carries) for (const k of descendants(st, a.id)) if (st.entities[k]?.c.physics?.kind === "dynamic" && !dependents.includes(k)) dependents.push(k);
    for (const k of dependents) { const gk = grabOf(st.entities[k].c);
      const lockK = [k, ...ancestors(st, k)].find((x) => lockedC(st.entities[x]?.c)); if (lockK) refuse("locked", `${idSaid(k)} rests on ${a.id}, and ${lockK === k ? "it" : idSaid(lockK)} is locked, so picking ${a.id} up would move it`, `take ${idSaid(k)} off first, or unlock ${idSaid(lockK)} (delete {id: '${idSaid(lockK)}', component: 'lock'})`, { lock: lockK });
      if (!may(st, actor, "editOthers") && !(gk && gk.enabled && admits(st, actor, gk.who))) refuse("rights", `${idSaid(k)} rests on ${a.id}, and you can't move ${idSaid(k)}`, "picking it up would move what's on it; ask someone who can to take it off first"); }
    const spec = st.entities["@world"]?.c["physics-engine"];
    let plan = null;
    let carriedUp = [];
    if (g.carries && dependents.length) {
      const ps = worldT(st, a.id).scale;
      carriedUp = dependents.filter((k) => !w.presence.holds[k]).map((k) => { const wt = worldT(st, k); const s3 = scratch(st, [setOp(k, "parent", { to: a.id })]); return { k, lt: localFrom(s3, a.id, wt) }; })
        .filter((x) => shearFree(ps, x.lt.q));
      const ops = carriedUp.flatMap(({ k, lt }) => [setOp(k, "parent", { to: a.id }), setOp(k, "transform", lt)]);
      carriedUp = carriedUp.map((x) => x.k);
      if (ops.length) plan = admit(w, st, { actor, cap: { kind: "system", ids: carriedUp, comps: ["transform", "parent"] } }, ops);
      dependents.length = 0;
    }
    if (dependents.length && spec && !carried(spec)) refuseForeign(spec, `picking that up would set ${dependents.map(idSaid).join(", ")} falling (they rest on it)`);
    if (dependents.length && !spec) {
      const ops = dependents.map((k) => { const b = objectAabb(st, k); const below = supportUnder(st, b, new Set([k, ...fam, ...descendants(st, k)])); const tk = worldT(st, k);
        return setOp(k, "transform", { ...tk, pos: [tk.pos[0], r3(tk.pos[1] - (b.min[1] - below.y)), tk.pos[2]] }); });
      plan = admit(w, st, { actor, cap: { kind: "system", ids: dependents, comps: ["transform"] } }, ops);
    }
    if (dependents.length && spec && carried(spec) && !groundReady(st)) groundOf(st).height(0, 0);
    let act = null;
    if ((spec && carried(spec)) || dependents.length || carriedUp.length) rateCheck(w, actor);
    const requestOnce = () => (act ??= w.append(requestOf(w, actor, "grab", a)));
    if (carriedUp.length && plan) { changeEntry(w, plan, requestOnce()); notes.push({ carried: carriedUp, why: `they were resting on ${a.id}, which carries: they ride along as its children now` }); }
    if (spec && carried(spec)) { w.append({ kind: "physics", actor, cause: requestOnce(), verb: live ? "catch" : "lift", body: { id: a.id } });
      if (live) notes.push({ id: a.id, why: "caught it in the air (logged: the sim had it)" }); }
    if (dependents.length) {
      if (spec && carried(spec)) {
        for (const k of dependents) w.append({ kind: "physics", actor, cause: requestOnce(), verb: "launch", body: { id: k, p: worldT(st, k).pos.slice(), yaw: qYaw(worldT(st, k).q), ...(ENGINES[st.entities["@world"]?.c["physics-engine"]?.engine]?.rotates ? { q: worldT(st, k).q.slice() } : {}), v: [0, 0, 0], handled: [actor] } });
        notes.push({ fell: dependents, why: `they were resting on ${a.id}; picking it up let them fall (physics will log where they land)` });
      } else {
        changeEntry(w, plan, requestOnce());
        notes.push({ setDown: dependents, why: `they were resting on ${a.id}; with no physics running they were set straight down` });
      }
    }
    const handled = [...new Set([...(prev?.handled ?? []), actor])];
    const hand = gripPoint(me);
    const facing = facingOf(w, actor);
    const q0 = (live && sf.sim.bodies[a.id]?.q) ? sf.sim.bodies[a.id].q.slice() : prev ? heldQ(w, prev) : t.q;
    const fromSock = !prev && parSock && isSocketC(st.entities[parSock]?.c) ? parSock : null;
    w.presence.holds[a.id] = { by: actor, since: w.now(), pose: { pos: hand, q: q0, scale: t.scale }, ...(facing !== null ? { facing } : {}), handled, ...how };
    if (fromSock) w.presence.holds[a.id].removedFromSocket = fromSock;
    w.savePresence();
    heldEvent(w, "grab", a.id, { by: actor, hand: how.hand, ...(how.grip ? { grip: how.grip } : {}), ...(act !== null ? { seq: act } : {}) });
    if (fromSock) {
      w.emitEvent?.({ event: "removed", from: fromSock, thing: a.id, by: actor, data: { id: a.id, socket: fromSock, host: st.entities[fromSock]?.c?.parent?.to ?? null, how: "grab" }, ts: w.now() });
    }
    w.emitEvent?.({ event: "grab", from: a.id, thing: a.id, by: actor, data: { hand: how.hand, ...(how.grip ? { grip: how.grip } : {}) }, ts: w.now() });
    return { ok: true, recorded: act !== null, holding: a.id, inHandAt: hand.map(r3), ...how, ...(notes.length ? { notes } : {}) };
  },
  put(w, actor, a, how = "put") {
    const me = body(w, actor); const h = gripOf(w, actor, a.id);
    const st = w.state(); occupiedRefuse(w, st, a.id, actor, "set down"); const t = worldT(st, a.id); const g = grabOf(st.entities[a.id].c);
    const facts = () => ({ handled: h.handled });
    const aiming = a.to !== undefined || a.socket !== undefined;
    if (aiming && (a.pos !== undefined || a.at !== undefined)) refuse("shape", "put goes into a socket (to) or to a point (pos, at), not both", "leave pos and at out: the socket says where");
    if (a.pos !== undefined) { if (!Array.isArray(a.pos) || a.pos.length !== 3 || a.pos.some((n) => !Number.isFinite(n))) refuse("shape", "put takes pos: [x, y, z] (or nothing: straight down)", "");
      const d0 = dist(gripPoint(me), a.pos); if (d0 > REACH) refuse("out-of-reach", `that's ${r3(d0)} m from you; you can reach ${REACH} m`, "move closer first"); }
    { const role = roleOf(st, actor); if (g && !admits(st, actor, g.who)) refuse("rights", `only ${whoWords(g.who)} may move ${a.id} by hand; ${youHold(st, actor)}`, `ask the owner to set ${g.source}.who`); }
    const aimed = aiming ? aimAt(w, st, a.id, g, a, gripPoint(me)) : null;
    if (aimed && g?.release === "return" && g.home) refuse("doesnt-apply", `${a.id} goes home when let go (its grabbable release is return), so it wouldn't stay in ${aimed.host}'s ${aimed.name} socket`, "keep holding it, or a builder can set its grabbable release: drop");
    if (g?.release === "return" && g.home) {
      const ret = returnPlan(w, st, a.id, g);
      if (ret.plan) admit(w, st, { actor, cap: { kind: "handle", ids: [a.id], comps: ["transform", "parent"] } }, ret.plan.ops);
      if (ret.plan) { rateCheck(w, actor); const act = w.append(requestOf(w, actor, "put", a, { ...facts(), release: "return" }));
        const back = returnHome(w, a.id, ret.plan, act); delete w.presence.holds[a.id]; w.savePresence(); heldEvent(w, "release", a.id, { by: actor, how: "return", seq: act });
        w.emitEvent?.({ event: "drop", from: a.id, thing: a.id, by: actor, data: { how: "return" }, ts: w.now() });
        return { ok: true, act, seq: back.seq, settled: { id: a.id, home: g.home }, handled: h.handled, release: "return", notes: [{ id: a.id, why: "its grabbable.release is return: it went home" }] }; }
    }
    const snap = aimed ? { to: aimed, notes: [] } : snapTarget(st, a.id, g, a.pos ?? h.pose.pos, w);
    if (snap.to) { const x = snap.to;
      const hs = worldT(st, x.id).scale; const scale = t.scale.map((v, i) => r3(v / hs[i]));
      const ops = [setOp(a.id, "parent", { to: x.id }), setOp(a.id, "transform", { pos: [0, 0, 0], q: [0, 0, 0, 1], scale })];
      const plan = admit(w, st, { actor, cap: { kind: "handle", ids: [a.id], comps: ["transform", "parent"] } }, ops);
      const act = w.append(requestOf(w, actor, "put", a, { ...facts(), release: "snap", socket: x.where }));
      const seq = changeEntry(w, plan, act); delete w.presence.holds[a.id]; w.savePresence(); heldEvent(w, "release", a.id, { by: actor, how: "snap", to: x.host, socket: x.name, in: x.id, seq: act });
      w.emitEvent?.({ event: "drop", from: a.id, thing: a.id, by: actor, data: { how: "snap", to: x.host, socket: x.name, in: x.id }, ts: w.now() });
      return { ok: true, seq, act, settled: { id: a.id, in: x.id }, handled: h.handled, release: "snap", notes: [{ id: a.id, snapped: x.where, why: `it fits ${x.host}'s ${x.name} socket (accepts ${x.sock.accepts.join(", ")})` }, ...(g?.returnAfter > 0 && g.home ? [{ id: a.id, goesHome: g.returnAfter, why: `left alone, it goes home in ${g.returnAfter} s (its grabbable returnAfter)` }] : []), ...snap.notes] };
    }
    const stay = g?.release === "stay";
    let pos = a.pos;
    if (pos === undefined && stay) pos = h.pose.pos.map(r3);
    if (a.at !== undefined && (!Array.isArray(a.at) || a.at.length !== 2 || a.at.some((n) => !Number.isFinite(n)))) refuse("shape", "put takes at: [x, z] (set it down there, on whatever is below)", "");
    if (pos === undefined) {
      const fam = new Set([a.id, ...descendants(st, a.id)]); const x = a.at ? a.at[0] : h.pose.pos[0], z = a.at ? a.at[1] : h.pose.pos[2];
      for (const k of Object.keys(w.presence.holds)) if (st.entities[k]) for (const d of [k, ...descendants(st, k)]) fam.add(d);
      const q = objectAabb(st, a.id); const under = q ? t.pos[1] - q.min[1] : 0;   // its origin can stand above or below its shape
      const sup = supportBelow(st, x, z, h.pose.pos[1], fam);
      pos = [r3(x), r3(sup.y + under), r3(z)]; }
    if (!Array.isArray(pos) || pos.length !== 3 || pos.some((n) => !Number.isFinite(n))) refuse("shape", "put takes pos: [x, y, z] (or nothing: straight down)", "");
    const d = dist(gripPoint(me), pos); if (d > REACH) refuse("out-of-reach", `that's ${r3(d)} m from you; you can reach ${REACH} m`, "move closer first");
    const q = a.q ?? heldQ(w, h); const value = unitTransform({ pos, q, scale: t.scale });
    if (g?.keep && g.keep !== "log" && w.play) {
      w.play.set(`${a.id}/grabbable.pose`, { pos: value.pos, q: value.q, scale: value.scale }, {
        actor: null,
        keep: g.keep,
        seenBy: "everyone",
        by: actor,
        ts: Math.floor(w.now()),
      });
      if (g.keep === "world") w.playValues?.markDirty?.("world", null);
      delete w.presence.holds[a.id]; w.savePresence(); heldEvent(w, "release", a.id, { by: actor, how: stay ? "stay" : how });
      (w.dirtyThings ??= new Map()).set(a.id, { pos: pos.slice(), by: actor });
      w.emitEvent?.({ event: "drop", from: a.id, thing: a.id, by: actor, data: { how: stay ? "stay" : how, pos, keep: g.keep }, ts: w.now() });
      return { ok: true, recorded: false, settled: { id: a.id, pos }, keep: g.keep, handled: h.handled, ...(stay ? { release: "stay" } : {}), ...(snap.notes.length ? { notes: snap.notes } : {}) };
    }
    const ops = [...(st.entities[a.id].c.parent ? [delOp(a.id, "parent")] : []), setOp(a.id, "transform", value)];
    const plan = admit(w, st, { actor, cap: { kind: "handle", ids: [a.id], comps: ["transform", "parent"] } }, ops);
    const bad = warnings(plan.after, [a.id], true).filter((x) => !(stay && (x.kind === "floating" || x.kind === "sunk")))
      .filter((x) => !(x.with && w.presence.holds[x.with]));
    if (bad.length && a.pos === undefined && !stay && fliesIn(st, a.id)) return EMBODIED_VERBS.drop(w, actor, { id: a.id, pos: [pos[0], r3(h.pose.pos[1]), pos[2]] });
    if (bad.length) refuse("implausible", `physics wouldn't leave ${a.id} there: ${bad.map((b) => b.kind + (b.with ? ` ${idSaid(b.with)}` : b.above ? ` above ${idSaid(b.above)}` : b.into ? ` into ${idSaid(b.into)}` : "")).join("; ")}`, "a settlement is a claim the authority checks; put it where it would really rest, or leave pos out to set it straight down", { problems: bad });
    const act = w.append(requestOf(w, actor, "put", a, { ...facts(), ...(stay ? { release: "stay" } : {}) }));
    const seq = changeEntry(w, plan, act);
    delete w.presence.holds[a.id]; w.savePresence(); heldEvent(w, "release", a.id, { by: actor, how: stay ? "stay" : how, seq: act });
    (w.dirtyThings ??= new Map()).set(a.id, { pos: pos.slice(), by: actor });
    w.emitEvent?.({ event: "drop", from: a.id, thing: a.id, by: actor, data: { how: stay ? "stay" : how, pos }, ts: w.now() });
    return { ok: true, seq, act, settled: { id: a.id, pos }, handled: h.handled, ...(stay ? { release: "stay" } : {}), ...(snap.notes.length ? { notes: snap.notes } : {}) };
  },
  throw(w, actor, a) {
    if (!Array.isArray(a.v) || a.v.length !== 3 || a.v.some((n) => !Number.isFinite(n))) refuse("shape", "throw needs v: [x, y, z] in m/s", "e.g. v: [0, 3, 4] tosses it up and forward (+z)");
    refuseSocket(w.state(), a.id, "thrown");
    const g = grabOf(w.state().entities[a.id]?.c);
    const why = !fliesIn(w.state(), a.id) ? (w.state().entities["@world"]?.c["physics-engine"] ? `${a.id} isn't physics {kind: 'dynamic'}, so it doesn't fly: it was set down` : "this world doesn't run physics, so it was set down")
      : g?.throw === 0 ? `${a.id} can't be thrown (its grabbable.throw is 0): it was let go` : g?.release === "return" ? null : undefined;
    if (why !== undefined) {
      const r = EMBODIED_VERBS.drop(w, actor, { id: a.id, ...(a.pos !== undefined ? { pos: a.pos } : {}) }, "throw");
      return r.ok && why ? { ...r, notes: [...(r.notes ?? []), { id: a.id, thrown: "set down", why }] } : r;
    }
    return launch(w, actor, a, "throw", g);
  },
  drop(w, actor, a, how = "drop") {
    if (a.hand !== undefined) { const h = gripOf(w, actor, a.id); if (!["left", "right"].includes(a.hand)) refuse("shape", "hand is left or right", "");
      if (h.second && (a.hand === h.second.hand || a.hand === h.hand)) {
        if (a.hand === h.hand) { h.hand = h.second.hand; delete h.offset; if (h.second.grip) h.grip = h.second.grip; else delete h.grip; }
        delete h.second; w.savePresence(); return { ok: true, recorded: false, holding: a.id, hand: h.hand, note: `your ${a.hand} hand let go; your ${h.hand} hand still holds it` }; }
      if (a.hand !== h.hand) refuse("not-holding", `your ${a.hand} hand isn't holding ${a.id} (your ${h.hand} hand is)`, `drop {id: '${a.id}'} lets go`); }
    const st = w.state(); const g = grabOf(st.entities[a.id]?.c);
    const sets = !fliesIn(st, a.id) || g?.release === "return" || g?.release === "stay" || (g && w.presence.holds[a.id]?.by === actor && snapTarget(st, a.id, g, a.pos ?? w.presence.holds[a.id].pose.pos).to);
    if (sets) {
      if (a.pos !== undefined) { const me = body(w, actor); const h = gripOf(w, actor, a.id); h.pose.pos = releasePos(me, a.pos); }
      return EMBODIED_VERBS.put(w, actor, { id: a.id }, how); }
    return launch(w, actor, { ...a, v: [0, 0, 0] }, "drop", g);
  },
  punt(w, actor, a, blast = null) {
    const me = blast ? { at: blast.from } : body(w, actor); const st = w.state(); const e = st.entities[a.id];
    if (!e) refuse("not-found", `no '${a.id}'`, "look lists what's here", { didYouMean: guessEntity(a.id, st) });
    refuseSocket(st, a.id, "punted"); offRefuse(st, a.id, "punted");
    const spec = flyingWorld(st);
    const ph = e.c.physics;
    if (ph?.kind !== "dynamic") refuse("not-dynamic", `${a.id} isn't something you can punt`, `a builder can make it so: set {id: '${a.id}', component: 'physics', value: {kind: 'dynamic'}}`);
    const need = ph.who ?? DEFAULT_WHO; if (!admits(st, actor, need)) refuse("rights", `only ${whoWords(need)} may punt ${a.id}`, "ask the owner to set physics.who: 'basic'");
    for (const k of [a.id, ...ancestors(st, a.id)]) if (lockedC(st.entities[k]?.c)) refuse("locked", `${k === a.id ? `${a.id} is locked` : `${a.id} is attached to ${k}, which is locked`}, so it can't be punted`, unlockFix(w, st, k), { lock: k });
    const held = w.presence.holds[a.id]; if (held) refuse("held", `${said(held.by)} is holding ${a.id}`, "grab it to take it (the latest grab wins), or wait till they let go");
    occupiedRefuse(w, st, a.id, actor, "punted");
    shaped(e, a.id, st.entities["@world"]?.c["physics-engine"] ?? null);
    if (a.v !== undefined && a.power !== undefined) refuse("shape", "punt takes v or power, not both", "v: [x, y, z] in m/s, or power (m/s) along the line from where you stand through it");
    const sf = w.sim(); const b = sf.sim?.bodies[a.id]; const flying = !!(sf.launched[a.id] && b && !b.resting);
    const t = worldT(st, a.id); const here = flying ? b.p : t.pos;
    const dx = here[0] - me.at[0], dz = here[2] - me.at[2], dh = Math.hypot(dx, dz), dy = here[1] - me.at[1];
    if (a.contact !== undefined) shoveGate(w, st, me, a, flying, actor);
    else if (!blast && (dh > KICK.reach || dy < KICK.below || dy > KICK.above)) refuse("out-of-reach", `${a.id} is ${r3(dh)} m from where you stand${dy > KICK.above ? `, ${r3(dy)} m up` : ""}; a punt reaches ${KICK.reach} m`, `move {to: [${r3(here[0] - (dh > 1e-6 ? dx / dh : 0) * 0.5)}, ${me.at[1]}, ${r3(here[2] - (dh > 1e-6 ? dz / dh : 1) * 0.5)}]} first`);
    let v;
    if (a.v !== undefined) { if (!Array.isArray(a.v) || a.v.length !== 3 || a.v.some((n) => !Number.isFinite(n))) refuse("shape", "punt's v is [x, y, z] in m/s", "e.g. v: [0, 2, 4]"); v = a.v.slice(); }
    else { const p = a.power ?? 4; if (!Number.isFinite(p) || p <= 0) refuse("shape", "power is a speed in m/s, above 0", "e.g. power: 4 (a hop), 10 (hard)");
      const fx = dh > 1e-6 ? dx / dh : 0, fz = dh > 1e-6 ? dz / dh : 1; const n = Math.hypot(fx, KICK.lift, fz); v = [fx / n * p, KICK.lift / n * p, fz / n * p]; }
    const notes = []; const max = ENGINES[spec.engine].maxSpeed; const sp = Math.hypot(...v);
    if (sp > max) { const sent = v; v = v.map((n) => n * max / sp); notes.push({ field: "v", sent, kept: v.map(r3), why: `capped at ${max} m/s` }); }
    if (!flying) admit(w, st, { actor, cap: { kind: "handle", via: "punt", ids: [a.id], comps: ["transform", "parent"] } }, [...(e.c.parent ? [delOp(a.id, "parent")] : []), setOp(a.id, "transform", { pos: t.pos.map(r3), q: t.q, scale: t.scale })]);
    else rateCheck(w, actor);
    const act = blast ? blast.act() : w.append(requestOf(w, actor, "punt", a, { ...(flying ? { volley: true } : {}) }));
    if (flying) w.append({ kind: "physics", actor, cause: act, verb: "catch", body: { id: a.id } });
    const seq = w.append({ kind: "physics", actor, cause: act, verb: "launch", body: { id: a.id, p: here.map(noNeg0), yaw: flying && !b.q ? noNeg0(b.yaw) : qYaw(flying ? b.q : t.q), ...(ENGINES[sf.spec.engine]?.rotates ? { q: (flying ? b.q : t.q).slice(), ...(flying ? { w: b.w.slice() } : {}) } : {}), v: v.map(noNeg0), handled: [actor] } });
    w.emitEvent?.({ event: "punt", from: a.id, thing: a.id, by: actor, data: { v: v.map(r3), speed: r3(Math.hypot(...v)), ...(flying ? { volley: true } : {}) }, ts: w.now() });
    return { ok: true, seq, act, flying: a.id, from: here.map(r3), v: v.map(r3), ...(flying ? { volley: true } : {}), ...(notes.length ? { notes } : {}), next: "wait (or any request) logs where it comes to rest" };
  },
  force(w, actor, a) {
    if (!Array.isArray(a.at) || a.at.length !== 3 || a.at.some((n) => !Number.isFinite(n))) refuse("shape", "force needs at: [x, y, z]", `force {at: [x, y, z], radius?: ${BLAST.radius.min}–${BLAST.radius.max} m (${BLAST.radius.dflt}), power?: ${BLAST.power.min}–${BLAST.power.max} m/s (${BLAST.power.dflt})}`);
    const st = w.state();
    if (!admits(st, actor, "builder")) refuse("rights", `only ${whoWords("builder")} may set off a blast; ${youHold(st, actor)}`, "ask a builder to, or the owner for a builder's role");
    const { radius, power } = blastArgs(a.radius, a.power);
    if (radius === null || power === null) refuse("shape", "radius and power are numbers", `radius ${BLAST.radius.min}–${BLAST.radius.max} m, power ${BLAST.power.min}–${BLAST.power.max} m/s`);
    const notes = [["radius", radius], ["power", power]].filter(([k, v]) => a[k] !== undefined && a[k] !== v).map(([k, v]) => ({ field: k, sent: a[k], kept: v, why: `held to ${BLAST[k].min}–${BLAST[k].max}` }));
    rateCheck(w, actor);
    let act = null; const requestOnce = () => (act ??= w.append(requestOf(w, actor, "force", a, { radius, power })));
    const punted = [], skipped = [], sf = w.sim();
    if (st.entities["@world"]?.c["physics-engine"]) {
      const near = [];
      for (const id of Object.keys(st.entities)) { if (st.entities[id].c.physics?.kind !== "dynamic") continue;
        const b = sf.launched[id] ? sf.sim?.bodies[id] : null; const p = b && !b.resting ? b.p : worldT(st, id)?.pos;
        const f = p && falloff(a.at, p, radius, power); if (f && f.mag >= BLAST.min) near.push([id, f]); }
      near.sort((x, y) => x[1].d - y[1].d);
      for (const [id, f] of near.slice(0, BLAST.things)) {
        try { const r = EMBODIED_VERBS.punt(w, actor, { id, power: f.mag }, { from: a.at, act: requestOnce }); punted.push({ id, v: r.v }); }
        catch (x) { if (!(x instanceof Refusal)) throw x; skipped.push({ id, code: x.code }); } }
    } else notes.push({ why: "this world runs no physics: things stay put" });
    const bodies = { shoved: 0, refused: 0 }, denied = [], from = w.presence.bodies[actor]?.at; let nFar = 0;
    for (const [who, b] of Object.entries(w.presence.bodies)) {
      const f = falloff(a.at, b.at, radius, power); if (!f || f.mag < BLAST.min) continue;
      const out = farFrom(w, actor, from, who); if (out) { bodies.refused++; nFar++; continue; }
      const m = Math.min(BLAST.body, f.mag);
      const g = bodyGate(w, actor, who, "shove", { uncounted: true, spec: f.n ? { lean: [noNeg0(r3(f.n[0] * m)), 0, noNeg0(r3(f.n[1] * m))] } : {} });
      if (!g.ok) { bodies.refused++; if (g.code === "consent") denied.push(who); } else { g.deliver(); bodies.shoved++; } }
    if (denied.length) noteBlastRefusals(w, actor, denied, "shove");
    if (nFar) notes.push({ why: `${nFar} ${nFar === 1 ? "body" : "bodies"} left be: ${from ? "out of this world's range" : "you have no body here to measure this world's range"} (${bodyRangeOf(w.presence.bodyDefault)} m) from${from ? " you" : "; move first"}` });
    requestOnce();
    return { ok: true, act, at: a.at, radius, power, bodies, punted, ...(skipped.length ? { skipped } : {}), ...(notes.length ? { notes } : {}) };
  },
  leave(w, actor) {
    const mine = Object.entries(w.presence.holds).filter(([, h]) => h.by === actor).map(([id]) => id);
    const wasLeaving = w.leaving; w.leaving = actor; let out; try { out = mine.map((id) => ({ id, r: request(w, actor, "drop", { id }) })); } finally { w.leaving = wasLeaving ?? null; }
    for (const { id, r } of out) if (!r.ok && w.presence.holds[id]?.by === actor) returnHeld(w, actor, id, r.refused?.real ?? r.refused?.code, "left");   // the true reason (a lock), not the one line a basic holder was told
    endDrivesBy(w, w.state(), actor);
    unwearAllForActor(w, actor, { reason: "leave" });
    releaseLeversForActor(w, actor);
    const releasedNotes = releaseNotesForActor(w, actor, Math.floor(w.now()));
    if (CTX.isAnon(actor)) C.forgetIdentity(w.presence, actor);
    const at = w.presence.bodies[actor]?.at, left = (w.presence.left ??= {}); delete left[actor];
    if (at && !CTX.isAnon(actor)) { left[actor] = at; for (const who of Object.keys(left).slice(0, -LEFT.max)) delete left[who]; }
    delete w.presence.bodies[actor]; forgetReaches(w.presence, actor); clearOccupant(w, actor);
    if (w.presence.inbox) delete w.presence.inbox[actor];   // it was for the body that left: a shove from before mustn't land on arrival
    w.savePresence();
    return { ok: true, left: true, dropped: out.map(({ id, r }) => ({ id, ok: r.ok, ...(r.refused ? { refused: r.refused.reason } : {}) })), ...(releasedNotes.length ? { releasedNotes } : {}) };
  },
  vacate(w, actor, a = {}) {
    if (a.socket !== undefined && (typeof a.socket !== "string" || !a.socket)) refuse("shape", "vacate's socket is the socket id you are leaving", "vacate {socket: '<socket id>'}");
    let st = w.state();
    const cur = w.presence.occupants?.[actor] ?? null;
    if (!cur) return { ok: true, vacated: false };
    if (a.socket !== undefined && cur.to !== a.socket) return { ok: true, vacated: false };
    endDrivesBy(w, st, actor);
    st = w.state();
    const sat = occupantOf(w, st, actor);
    const at = sat ? vacateAt(w, st, actor, sat.to) : null;
    clearOccupant(w, actor);
    const standHost = st.entities[cur.to]?.c?.parent?.to ?? cur.to;
    w.emitEvent?.({ event: "stand", from: standHost, thing: standHost, by: actor, data: { socket: cur.to }, ts: w.now() });
    return { ok: true, vacated: true, socket: cur.to, ...(at ? { at } : {}) };
  },
  wait(w) {
    const sf = w.sim(); const now = w.now();
    // a reader without inspect hears of what they perceive only, before the cap: another's rests can't push theirs out
    const sees = CTX.seen ?? (() => true);
    const rests = recentRests(w, now, sees).map((r) => {
      const par = sf.st.entities[r.id]?.c.parent?.to;
      return { id: r.id, at: r.at.map(r3), ...(r.lost ? { lost: r.lost === "home" ? "landed outside the world; it's back at its home" : "landed outside the world; it's back where it was picked up" } : { on: par ?? "ground" }), secondsAgo: Math.round((now - r.when) / 1000) }; });
    const stuck = sf.rested.filter((r) => sees(r.id)).map((r) => ({ id: r.id, launch: r.seq, at: r.p.map(r3), why: (w.unsettled ?? []).find((u) => u.id === r.id)?.reason ?? "not yet logged" }));
    return { ok: true, inFlight: livePoses(sf), ...(rests.length ? { cameToRest: rests } : {}), ...(stuck.length ? { unsettled: stuck } : {}) };
  },
};
export { EMBODIED_VERBS };
