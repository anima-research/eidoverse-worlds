// Old names still accepted for a renamed route or setting, each with its removal date (hygiene-check fails once one passes).
// by "server": the world server accepts the old name from an older caller. by "door": the MCPL server asks a world
// server not yet updated by the old name.
export const SHIMS = [
  { old: "/snap", new: "/screenshot", removeAfter: "2027-03-01" },
  { old: "/snap", new: "/screenshot", removeAfter: "2027-03-01", by: "door" },
  { old: "SNAP_TIMEOUT_SEC", new: "SCREENSHOT_TIMEOUT_SEC", removeAfter: "2027-03-01" },
  { old: "SNAP_SWEEP_GRACE_SEC", new: "SCREENSHOT_SWEEP_GRACE_SEC", removeAfter: "2027-03-01" },
  { old: "SNAP_SWEEP_EVERY_SEC", new: "SCREENSHOT_SWEEP_EVERY_SEC", removeAfter: "2027-03-01" },
  { old: "SNAP_CALL_BUDGET_MS", new: "SCREENSHOT_CALL_BUDGET_MS", removeAfter: "2027-03-01" },
];

const warned = new Set();
const shimFor = (name, by = "server") => {
  const s = SHIMS.find((x) => x.new === name && (x.by ?? "server") === by);
  if (!s) throw new Error(`no shim names ${name}`);
  return s;
};
/** Say once per process that an old name was used, naming the new one. */
export function warnOld(s, warn = console.warn) {
  if (warned.has(s)) return;
  warned.add(s);
  warn(`[shim] ${s.old} is the old name of ${s.new}; it still works until ${s.removeAfter}. Use ${s.new}.`);
}

/** The env name to read for setting `name`: itself when set, else its old name when that is set (said once), else itself. */
export function envName(name, env = globalThis.process?.env ?? {}) {
  if ((env[name] ?? "").trim() !== "") return name;
  const s = shimFor(name);
  if ((env[s.old] ?? "").trim() !== "") { warnOld(s); return s.old; }
  return name;
}

/** Whether a request path is the route `path` or its old name (the old one said once). */
export function isRoute(pathname, path) {
  if (pathname === path) return true;
  const s = shimFor(path);
  if (pathname !== s.old) return false;
  warnOld(s);
  return true;
}

/** The old name to ask a world server that has no route `path` yet (one that answers it with its plain "not found"),
 *  said once; null when there is none. */
export function oldRouteOf(path, warn = console.warn) {
  const s = SHIMS.find((x) => x.new === path && x.by === "door");
  if (!s) return null;
  if (!warned.has(s)) { warned.add(s); warn(`[shim] this world server has no ${s.new} yet, so the MCPL server asked for ${s.old} instead. This fallback goes away after ${s.removeAfter}, so please update the world server.`); }
  return s.old;
}

/** A response to an old route name carries its date and its successor (RFC 8594 Sunset, RFC 5829 successor-version),
 *  so a remote caller learns both, not only the server's log. Sunset is the end of the removeAfter day, UTC. */
export function markOldRoute(pathname, res) {
  const s = SHIMS.find((x) => (x.by ?? "server") === "server" && x.old.startsWith("/") && x.old === pathname);
  if (!s || !res?.headers) return res;
  res.headers.set("sunset", new Date(Date.parse(`${s.removeAfter}T00:00:00Z`) + 86_400_000).toUTCString());
  res.headers.set("link", `<${s.new}>; rel="successor-version"`);
  return res;
}

/** The shims whose removeAfter (YYYY-MM-DD) is before `today` (YYYY-MM-DD, UTC). */
export const expiredShims = (shims = SHIMS, today = new Date().toISOString().slice(0, 10)) =>
  shims.filter((s) => !/^\d{4}-\d{2}-\d{2}$/.test(s.removeAfter) || s.removeAfter < today);
