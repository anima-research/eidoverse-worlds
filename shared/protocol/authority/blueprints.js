import { foldedValue, isEntityId, REDACTED } from "../fold.js";
import { isObj } from "../is.js";
import { COMPONENTS, mapRefs } from "../componentspec.js";
import { r3 } from "../round.js";
import { UP } from "./ctx.js";
import { refuse, said, unseen } from "./refuse.js";
import { clone, createOps, delOp, setOp } from "./storage.js";
import { descendants, worldT } from "./math.js";
import { creatorOf } from "./rights.js";
import { objectsOn } from "../features.js";
import { unstampShape } from "../objects.js";
import { bookWithin } from "../../book.js";
/** A copy's top is an object (objects.js) where the world has objects; where it doesn't, a copy carries no roots. */
const rooted = (w, c, top) => { if (!objectsOn(w)) delete c["object-root"]; else if (top && c.socket === undefined) c["object-root"] = {}; return c; };   // a socket is never a root
const guess = (...a) => UP.guess(...a);
const guessThing = (...a) => UP.guessThing(...a);
const mint = (...a) => UP.mint(...a);
const resolve = (...a) => UP.resolve(...a);

const BLUEPRINTS = "blueprints:";
const blueprintKey = (h) => `${BLUEPRINTS}${String(h).replace(/^sha256:/, "")}`;
const isPublished = (st, h) => !!st.entities["@world"]?.c[blueprintKey(h)];
function rebindAll(c, f) {
  for (const k of Object.keys(c)) { if (k === "parent" || k === "copy-of") continue;
    const r = mapRefs(k, c[k], (x, at) => f(x, at, k)); if (r.value === undefined) delete c[k]; else c[k] = r.value; }
  return c;
}
function publishLinks(ctx, a, inside, keyOf, partsOf) {
  const outside = [], unwired = [];
  const parts = partsOf((id, c) => rebindAll(c, (x, at) => { if (inside.has(x)) return keyOf(x); if (a.unwire) { unwired.push({ from: `${id}.${at}`, to: x }); return null; } outside.push({ from: `${id}.${at}`, to: x }); return x; }));
  if (outside.length) refuse("outside-link", `${outside.length} link(s) point outside what you're publishing: ${outside.slice(0, 6).map((o) => `${o.from} → ${o.to}`).join(", ")}`,
    "publish those things too (from: [them, …]), or send unwire: true to publish without those links (each is dropped and listed)", { links: outside });
  if (unwired.length) ctx.notes.push({ unwired, why: "these links pointed outside what you published: dropped from the record (unwire: true)" });
  return parts;
}
function buildPublish(ctx, a, w) {
  const roots = Array.isArray(a.from) ? a.from : [a.from];
  for (const r of roots) if (!ctx.st.entities[r]) refuse("not-found", `no '${r}'`, "look lists what's here", { didYouMean: guessThing(r, ctx.st) });
  if (roots.length > 1) return publishGroup(ctx, a, w, roots);
  const from = roots[0];
  const ids = [from, ...descendants(ctx.st, from)];
  const keyOf = partKeys(ctx.st, ids, ctx.st.entities[from].c["copy-of"]?.from);
  const parts = publishLinks(ctx, a, new Set(ids), keyOf, (fix) => ids.map((id) => { const c = clone(ctx.st.entities[id].c); delete c["copy-of"];
    if (id === from) { delete c.parent; c.transform = { ...c.transform, pos: [0, 0, 0] }; }
    else if (c.parent) c.parent = { ...c.parent, to: keyOf(c.parent.to) };
    return { key: keyOf(id), components: fix(id, c) }; }));
  const record = { name: a.name ?? from, root: keyOf(from), parts, by: ctx.actor };
  const hash = w.putBlob(record);
  ctx.notes.push({ record: hash, parts: parts.length });
  ctx.refs.add("@world");
  return [setOp("@world", blueprintKey(hash), { name: record.name, parts: parts.length })];
}
function publishGroup(ctx, a, w, roots) {
  const all = [...new Set(roots.flatMap((r) => [r, ...descendants(ctx.st, r)]))];
  const up = roots.map((r) => ctx.st.entities[r].c.parent?.to); const lineage = up[0] && up.every((p) => p === up[0]) ? ctx.st.entities[up[0]]?.c["copy-of"]?.from : undefined;
  const keyOf = partKeys(ctx.st, all, lineage, ["root"]);
  const ws = roots.map((r) => worldT(ctx.st, r).pos); const cx = ws.reduce((t, p) => t + p[0], 0) / ws.length, cz = ws.reduce((t, p) => t + p[2], 0) / ws.length;
  const parts = [{ key: "root", components: { transform: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] }, label: a.name } },
    ...publishLinks(ctx, a, new Set(all), keyOf, (fix) => all.map((id) => { const c = clone(ctx.st.entities[id].c); delete c["copy-of"];
      if (roots.includes(id)) { const t = worldT(ctx.st, id); c.transform = { ...t, pos: [r3(t.pos[0] - cx), r3(t.pos[1]), r3(t.pos[2] - cz)] }; c.parent = { to: "root" }; }
      else c.parent = { ...c.parent, to: keyOf(c.parent.to) };
      return { key: keyOf(id), components: fix(id, c) }; }))];
  const record = { name: a.name ?? "group", root: "root", parts, by: ctx.actor };
  const hash = w.putBlob(record); ctx.notes.push({ record: hash, parts: parts.length, roots: roots.length }); ctx.refs.add("@world");
  return [setOp("@world", blueprintKey(hash), { name: record.name, parts: parts.length })];
}
function partKeys(st, ids, lineage, reserved = []) {
  const taken = new Set(reserved); const out = new Map();
  const own = (id) => { const b = st.entities[id].c["copy-of"]; return lineage !== undefined && b?.from === lineage && typeof b.key === "string" ? b.key : null; };
  for (const pass of [true, false]) for (const id of ids) { if (out.has(id) || !!own(id) !== pass) continue;
    const want = own(id) ?? id; const k = taken.has(want) ? null : want;
    let key = k ?? (taken.has(id) ? null : id); for (let n = 2; key === null; n++) if (!taken.has(`${id}-${n}`)) key = `${id}-${n}`;
    taken.add(key); out.set(id, key); }
  return (id) => out.get(id) ?? id;
}
function partIds(st, copy, rootKey, keys) {
  const map = new Map([[rootKey, copy]]); const used = new Set([copy]);
  for (const k of keys) { if (map.has(k)) continue; const id = mint(st, used); used.add(id); map.set(k, id); }
  return map;
}
function buildUpdate(ctx, a, w) {
  const root = ctx.st.entities[a.copy]; if (!root?.c["copy-of"]) refuse("not-a-copy", `${a.copy} isn't a blueprint copy`, "update offers a newer record to a copy placed from a blueprint; inspect shows a copy's copy-of");
  let base, theirs; try { base = w.getBlob(root.c["copy-of"].from); theirs = w.getBlob(a.to); } catch { refuse("not-found", "unknown record", "find {kind: 'blueprint'}"); }
  if (!isPublished(ctx.st, a.to)) refuse("not-published", `${a.to} isn't one of this world's blueprints`, "find {kind: 'blueprint'} lists this world's blueprints");
  const have = new Map(); for (const id of [a.copy, ...descendants(ctx.st, a.copy)]) { const k = ctx.st.entities[id].c["copy-of"]?.key; if (k !== undefined && !have.has(k)) have.set(k, id); }
  const fresh = partIds(ctx.st, a.copy, base.root, theirs.parts.map((p) => p.key).filter((k) => !have.has(k)));
  const idOf = (key) => (key === base.root ? a.copy : have.get(key) ?? fresh.get(key));
  const inIds = (c) => { const o = rebindAll(clone(c), (x) => idOf(x) ?? null); if (o.parent) o.parent = { ...o.parent, to: idOf(o.parent.to) }; return o; };
  const folded = (key, c) => Object.fromEntries(Object.entries(inIds(c)).map(([k, v]) => [k, foldedValue(idOf(key), k, v)]));   // a record's parts as the copy's own folded values are read (an old member is basic)
  const B = Object.fromEntries(base.parts.map((p) => [p.key, folded(p.key, p.components)])), T = Object.fromEntries(theirs.parts.map((p) => [p.key, folded(p.key, p.components)]));
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const ops = [], made = [], conflicts = [], kept = [], orphaned = [];
  const unstamp = unstampShape;
  const onlyStamp = (k, v) => k === "physics" && eq(Object.keys(unstamp(k, v) ?? {}), ["kind"]) && (v.kind === "static" || v.kind === "kinematic");
  const skipComp = new Set(["copy-of", "parent"]);
  const unmerged = new Set(["copy-of"]);
  for (const key of new Set([...Object.keys(B), ...Object.keys(T)])) {
    const id = idOf(key), mineE = ctx.st.entities[id];
    if (!B[key]) { const c = clone(T[key]); c["copy-of"] = { from: a.to, key }; rooted(w ?? ctx.w, c, key === base.root);
      made.push(...createOps(id, c)); continue; }
    if (!T[key]) { if (mineE && Object.keys(B[key]).every((k) => skipComp.has(k) || eq(unstamp(k, B[key][k]), unstamp(k, mineE.c[k]))) && Object.keys(mineE.c).every((k) => skipComp.has(k) || Object.hasOwn(B[key], k) || onlyStamp(k, mineE.c[k]))) ops.push(delOp(id)); else if (mineE) orphaned.push(id); continue; }
    if (!mineE) { kept.push({ id, why: "you deleted it in this copy" }); continue; }
    for (const comp of new Set([...Object.keys(B[key]), ...Object.keys(T[key])])) {
      if (unmerged.has(comp) || (key === base.root && (comp === "transform" || comp === "parent"))) continue;
      const b = B[key][comp], t = T[key][comp], m = mineE.c[comp];
      if (eq(b, t)) continue;
      if (eq(m, b)) { ops.push(t === undefined ? delOp(id, comp) : setOp(id, comp, t)); continue; }
      if (eq(m, t)) continue;
      if (isObj(b) && isObj(t) && isObj(m)) {
        const out = clone(m); const clash = [];
        const reading = comp === "book" ? ["open", "page"] : [];   // where people have read to in the copy isn't its maker's to change
        for (const f of new Set([...Object.keys(b), ...Object.keys(t)])) { if (reading.includes(f) || eq(b[f], t[f])) continue; if (eq(m[f], b[f])) { if (t[f] === undefined) delete out[f]; else out[f] = clone(t[f]); } else if (!eq(m[f], t[f])) clash.push(f); }
        if (clash.length) conflicts.push({ id, component: comp, fields: clash, yours: Object.fromEntries(clash.map((f) => [f, m[f]])), theirs: Object.fromEntries(clash.map((f) => [f, t[f]])) });
        if (!eq(out, m)) ops.push(setOp(id, comp, out)); else if (!clash.length) kept.push({ id, component: comp });
      } else conflicts.push({ id, component: comp, yours: m, theirs: t });
    }
  }
  if (conflicts.length && !a.resolve) refuse("conflicts", `${conflicts.length} part(s) changed both here and upstream`, "re-send with resolve: {\"<id>.<component>.<field>\": \"yours\"|\"theirs\"} for a field, or {\"<id>.<component>\": …} for a whole value; conflicts lists each one with yours and theirs", { conflicts });
  if (a.resolve != null) { const keys = new Set(conflicts.flatMap((c) => (c.fields ? c.fields.map((f) => `${c.id}.${c.component}.${f}`) : [`${c.id}.${c.component}`])));
    const res = a.resolve && typeof a.resolve === "object" && !Array.isArray(a.resolve) ? a.resolve : null;
    if (!res) refuse("shape", "resolve is an object of conflict keys", "resolve: {\"<id>.<component>.<field>\": \"yours\"|\"theirs\"}", { conflicts });
    const bad = Object.entries(res).filter(([k, v]) => !keys.has(k) || (v !== "yours" && v !== "theirs"));
    if (bad.length) refuse("shape", `resolve names ${bad.map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(", ")}, which ${bad.length === 1 ? "isn't" : "aren't"} one of this update's conflicts with "yours" or "theirs"`,
      keys.size ? `this update's conflict keys: ${[...keys].join(", ")}` : "this update has no conflicts: leave resolve out", { conflicts });
    const missing = [...keys].filter((k) => !Object.hasOwn(res, k));
    if (missing.length) refuse("shape", `resolve leaves out ${missing.join(", ")}: once you resolve, name every conflict`, `add each as "yours" or "theirs"; conflicts lists each one with yours and theirs`, { conflicts }); }
  for (const c of conflicts) { const id = c.id; for (const f of c.fields ?? [null]) { const choice = a.resolve?.[f ? `${id}.${c.component}.${f}` : `${id}.${c.component}`] ?? "yours";
      if (choice === "theirs") { const cur = ops.findLast((o) => o.id === id && o.comp === c.component)?.value ?? clone(ctx.st.entities[id].c[c.component]);
        const v = f ? { ...cur, [f]: c.theirs[f] } : c.theirs; ops.push(setOp(id, c.component, v)); } } }
  for (const o of ops) if (o.op === "set" && o.comp === "book" && isObj(o.value)) o.value = bookWithin(o.value);
  ops.push(setOp(a.copy, "copy-of", { ...root.c["copy-of"], from: a.to }));
  const was = root.c["copy-of"].from;
  for (const [key, id] of have) { const c = ctx.st.entities[id]?.c["copy-of"];
    if (id !== a.copy && T[key] && c?.from === was) ops.push(setOp(id, "copy-of", { ...c, from: a.to })); }
  ops.unshift(...made);
  if (orphaned.length) ctx.notes.push({ orphaned, why: "gone upstream but you changed them here: kept, still yours" });
  if (kept.length) ctx.notes.push({ keptYours: kept });
  for (const o of ops) ctx.refs.add(o.id);
  return ops;
}
// create's at as {pos, yaw | q, scale}: one checker for a plain create (writes.js createAt) and a create from here, so
// each refusal names the wrong part the same way at both (writes.js imports this layer, not the other way)
const AT_KEYS = ["pos", "yaw", "q", "scale"];
const atNums = (v, n) => Array.isArray(v) && v.length === n && v.every(Number.isFinite);
/** Refuses an object at whose parts are wrong (an unknown key, pos not [x, y, z], a yaw that isn't a number, yaw with q). */
export function checkAtObject(at, fix) {
  const keys = Object.keys(at);
  if (!keys.length) refuse("shape", `create's at {} names nothing: give pos, yaw, q or scale`, fix);
  const odd = keys.find((k) => !AT_KEYS.includes(k));
  if (odd !== undefined) refuse("shape", `create's at: ${JSON.stringify(odd).slice(0, 40)} isn't one of pos, yaw, q, scale`, fix, { didYouMean: guess(odd, AT_KEYS) });
  if (at.pos !== undefined && !atNums(at.pos, 3)) refuse("shape", `create's at: pos is three numbers [x, y, z]: got ${JSON.stringify(at.pos)?.slice(0, 60)}`, fix);
  if (at.yaw !== undefined && !Number.isFinite(at.yaw)) refuse("shape", `create's at: yaw is a number (radians): got ${JSON.stringify(at.yaw)?.slice(0, 40)}`, fix);
  if (at.yaw !== undefined && at.q !== undefined) refuse("shape", "create's at: yaw or q, not both", fix);
}

function buildCreateFrom(ctx, a) {
  if (a.at !== undefined && (!a.at || typeof a.at !== "object" || Array.isArray(a.at))) refuse("shape", `with from, at is {pos, yaw|q}: got ${JSON.stringify(a.at).slice(0, 80)}`, "create {from, at: {pos: [x, y, z], yaw}}");
  if (a.at !== undefined) checkAtObject(a.at, "create {from, at: {pos: [x, y, z], yaw}}");
  if (typeof a.from === "string" && !a.from.startsWith("sha256:")) return buildDuplicate(ctx, a);
  const w = ctx.w; let rec;
  try { rec = w.getBlob(a.from); } catch { refuse("not-found", `no blueprint ${a.from}`, "find {kind: 'blueprint'} lists this world's blueprints"); }
  if (!isPublished(ctx.st, a.from)) refuse("not-published", `${a.from} isn't one of this world's blueprints`, "publish it here first");
  const id = a.id ?? mint(ctx.st);
  if (!isEntityId(id) || id === "@world") refuse("shape", `'${id}' isn't an id you can make`, "§3.1: a–z, 0–9 and '-', up to 64; or leave id out");
  if (ctx.st.entities[id]) refuse("exists", `'${id}' already exists`, "choose another id for the copy");
  const ids = partIds(ctx.st, id, rec.root, rec.parts.map((p) => p.key));
  const seen = new Set(), used = new Set([...ids.values()]); const idAt = rec.parts.map((p) => { if (!seen.has(p.key)) { seen.add(p.key); return ids.get(p.key); }
    const x = mint(ctx.st, used); used.add(x); return x; });
  const ops = [], unbound = [];
  for (const [i, p] of rec.parts.entries()) { const c = clone(p.components);
    if (p.key === rec.root && i === rec.parts.findIndex((q) => q.key === rec.root)) c.transform = resolve(ctx, id, "transform", { ...c.transform, ...(a.at ?? {}) });
    if (c.parent) c.parent = { ...c.parent, to: ids.get(c.parent.to) };
    rebindAll(c, (x, at) => { if (ids.has(x)) return ids.get(x); unbound.push({ from: `${idAt[i]}.${at}`, was: x }); return null; });
    c["copy-of"] = { from: a.from, key: p.key };
    rooted(w, c, idAt[i] === id);
    ops.push(...createOps(idAt[i], c)); ctx.refs.add(idAt[i]); }
  if (unbound.length) ctx.notes.push({ unbound, why: "the record named things that aren't parts of it: those links aren't wired in the copy (set them again)" });
  return ops;
}

function buildDuplicate(ctx, a) {
  const st = ctx.st, src = a.from;
  if (src === "@world" || !st.entities[src]) refuse("not-found", `no thing called '${src}' to copy`, "from takes a blueprint hash (sha256:…) or the id of a thing here", { didYouMean: guessThing(String(src), st) });
  const all = [src, ...descendants(st, src)];
  const sc = st.entities[src].c;
  const id = a.id ?? mint(st);
  if (!isEntityId(id) || id === "@world") refuse("shape", `'${id}' isn't an id you can make`, "§3.1: a–z, 0–9 and '-', up to 64; or leave id out");
  if (st.entities[id]) refuse("exists", `'${id}' already exists`, "choose another id for the copy");
  const ids = partIds(st, id, src, all);
  const ops = []; let locks = 0; const keptLinks = [];
  for (const sid of all) { const orig = st.entities[sid].c; const c = clone(orig);
    if ("lock" in c) { delete c.lock; locks++; }
    for (const k of Object.keys(orig)) if (orig[k] === REDACTED) delete c[k];
    if (c.parent && typeof c.parent.to === "string") c.parent = { ...c.parent, to: ids.get(c.parent.to) ?? c.parent.to };
    rebindAll(c, (x, at) => { if (ids.has(x)) return ids.get(x); keptLinks.push({ from: `${ids.get(sid)}.${at}`, to: x, why: `${x} wasn't copied` }); return x; });
    if (sid === src) { const t = { ...COMPONENTS.transform.defaults, ...(c.transform ?? {}) };
      c.transform = resolve(ctx, id, "transform", a.at ?? { pos: [t.pos[0] + 0.5, t.pos[1], t.pos[2]] }, t); }
    rooted(ctx.w, c, sid === src);
    ops.push(...createOps(ids.get(sid), c)); ctx.refs.add(ids.get(sid)); }
  ctx.notes.push({ copied: src, as: id, parts: all.length, ...(locks ? { why: "a lock isn't copied: the copy is free to move" } : {}), ...(keptLinks.length ? { keptLinks } : {}) });
  return ops;
}

/** A thing as a refusal names it: its label and id; to a reader without inspect who can't perceive it (authority.js
 *  askerSees), "something" (a hidden wall found by walking into it is there, but not who made it or what it is called). */
const thingSaid = (st, id) => { if (unseen(id)) return "something";
  const l = st?.entities?.[id]?.c?.label; return typeof l === "string" && l.trim() ? `${l.trim()} (${id})` : id; };
export { BLUEPRINTS, buildCreateFrom, buildPublish, buildUpdate, thingSaid };
