// Old names still accepted for a renamed route or setting, each with its removal date (hygiene-check fails once one passes).
export const SHIMS = [
  { old: "/snap", new: "/screenshot", removeAfter: "2027-03-01" },
  { old: "SNAP_TIMEOUT_SEC", new: "SCREENSHOT_TIMEOUT_SEC", removeAfter: "2027-03-01" },
  { old: "SNAP_SWEEP_GRACE_SEC", new: "SCREENSHOT_SWEEP_GRACE_SEC", removeAfter: "2027-03-01" },
  { old: "SNAP_SWEEP_EVERY_SEC", new: "SCREENSHOT_SWEEP_EVERY_SEC", removeAfter: "2027-03-01" },
  { old: "SNAP_CALL_BUDGET_MS", new: "SCREENSHOT_CALL_BUDGET_MS", removeAfter: "2027-03-01" },
];

const warned = new Set();
const shimFor = (name) => {
  const s = SHIMS.find((x) => x.new === name);
  if (!s) throw new Error(`no shim names ${name}`);
  return s;
};
/** Say once per process that an old name was used, naming the new one. */
export function warnOld(s, warn = console.warn) {
  if (warned.has(s.old)) return;
  warned.add(s.old);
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

/** The shims whose removeAfter (YYYY-MM-DD) is before `today` (YYYY-MM-DD, UTC). */
export const expiredShims = (shims = SHIMS, today = new Date().toISOString().slice(0, 10)) =>
  shims.filter((s) => !/^\d{4}-\d{2}-\d{2}$/.test(s.removeAfter) || s.removeAfter < today);
