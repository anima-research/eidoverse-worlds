// The one legacy role rule the fold reads (PROTOCOL §3, §7): frozen, and a leaf (it imports only is.js), so a change to
// roles.js never refolds a world's cache. Mirrored by spec/conformance/reader.py canon_roles.
import { isObj } from "./is.js";

/** A value with `member` (the basic role's earlier id) as `basic` in every role position: the fold reads every set
 *  through this (fold.js), and so do the gate and the door of an unloaded world, so nothing reading folded state sees
 *  member (PROTOCOL §3, §7). */
export function canonRoles(id, comp, v) {
  if (!isObj(v)) return v;
  const one = (r) => (r === "member" ? "basic" : r);
  const who = (o) => { if (!isObj(o) || o.who === undefined) return o; const w = o.who;
    if (!isObj(w) || !Array.isArray(w.roles) || !w.roles.includes("member")) return { ...o, who: one(w) };
    const rs = w.roles.map(one); return { ...o, who: { ...w, roles: rs.filter((r, i) => r !== "basic" || rs.indexOf("basic") === i) } }; };
  if (id === "@world" && comp === "default-role") return { ...v, ...("role" in v ? { role: one(v.role) } : {}), ...("guests" in v ? { guests: one(v.guests) } : {}) };
  if (id === "@world" && comp.startsWith("roles:")) return "role" in v ? { ...v, role: one(v.role) } : v;
  if (id === "@world" && comp === "role-defs") return Object.fromEntries(Object.entries(v).filter(([k]) => k !== "member" || !Object.hasOwn(v, "basic")).map(([k, d]) => [one(k), d]));
  if (comp === "physics" || comp === "grabbable" || comp === "station") return who(v);
  if (comp === "reactions") return Object.fromEntries(Object.entries(v).map(([k, h]) => [k, who(h)]));
  return v;
}
