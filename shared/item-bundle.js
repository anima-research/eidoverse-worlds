// shared/item-bundle.js — `license`, `checkSubtreeCopyable`, and 512-Part Portable `items`
// (`item-save` / `item-place` with stable `copy-of.key` preservation & deterministic `itemHash`).
import { sha256 } from "./protocol/hash.js";
import { jcs, REDACTED } from "./protocol/fold.js";
import { PERSON_ID } from "./protocol/ids.js";
import { mapRefs, defOf } from "./protocol/component-spec.js";
import { creatorOf, may } from "./protocol/authority/rights.js";
import { refuse } from "./protocol/authority/refuse.js";
import { clone, createOps } from "./protocol/authority/storage.js";
import { objectsOn } from "./protocol/features.js";
import { UP } from "./protocol/authority/ctx.js";

export const MAX_ITEM_PARTS = 512;
export const ITEM_FORMAT = "eidoverse-item";
export const ITEM_VERSION = 1;
export const DEFAULT_LICENSE = Object.freeze({ copy: "no", train: "no" });
export const INLINED_PRESETS_COMP = "eidoverse/inlined-presets";

const SHA256_REF_RE = /^sha256:([0-9a-f]{64})(?:\.([a-z0-9]{1,12}))?$/;
const WORLD_PRESET_RE = /^@world\.([a-z][a-z0-9-]*:[a-z0-9][a-z0-9-]*)$/;

/** Resolve a thing's `license` component with defaults (`copy: "no"`, `train: "no"`). */
export function licenseOf(c) {
  const lic = c?.license;
  if (!lic || typeof lic !== "object" || Array.isArray(lic)) return { ...DEFAULT_LICENSE };
  return {
    copy: lic.copy === "yes" ? "yes" : "no",
    train: lic.train === "yes" || lic.train === "ask" ? lic.train : "no",
    ...(typeof lic.credit === "string" ? { credit: lic.credit } : {}),
    ...(typeof lic.url === "string" ? { url: lic.url } : {}),
  };
}

/** Collect `rootId` and all descendants in deterministic pre-order DFS,
 *  sorting sibling children at each parent by `entity.born` asc (tie-break by `id`). */
export function deterministicSubtree(st, rootId) {
  if (!st?.entities?.[rootId]) return [];
  const children = new Map();
  for (const [eid, ent] of Object.entries(st.entities)) {
    const p = ent?.c?.parent?.to;
    if (typeof p === "string" && st.entities[p]) {
      let list = children.get(p);
      if (!list) { list = []; children.set(p, list); }
      list.push(eid);
    }
  }
  for (const list of children.values()) {
    list.sort((a, b) => {
      const ba = Number.isInteger(st.entities[a]?.born) ? st.entities[a].born : 0;
      const bb = Number.isInteger(st.entities[b]?.born) ? st.entities[b].born : 0;
      return (ba - bb) || (a < b ? -1 : a > b ? 1 : 0);
    });
  }
  const out = [];
  const visited = new Set();
  const visit = (id) => {
    if (visited.has(id) || !st.entities[id]) return;
    visited.add(id);
    out.push(id);
    for (const child of children.get(id) ?? []) visit(child);
  };
  visit(rootId);
  return out;
}

/** Shared copyability gate for `item-save`, `export`, and `avatar-from`.
 *  Every entity in `id`'s subtree must satisfy `creatorOf === caller || license.copy === "yes"`.
 *  Accepts either a world (`w`) or a folded state (`st`, with optional `{ creatorFn }`). */
export function checkSubtreeCopyable(stOrW, id, caller, { creatorFn = null } = {}) {
  const isWorld = typeof stOrW?.state === "function";
  const st = isWorld ? stOrW.state() : stOrW;
  if (!st?.entities?.[id]) {
    return { ok: false, code: "not-found", blockedBy: id, reason: `no thing called '${id}'` };
  }
  const getCreator = typeof creatorFn === "function"
    ? creatorFn
    : (isWorld
      ? (eid) => creatorOf(stOrW, eid)?.by ?? null
      : (eid) => st.entities[eid]?.creator ?? st.entities[eid]?.madeBy ?? null);

  const ids = deterministicSubtree(st, id);
  for (const eid of ids) {
    const lic = licenseOf(st.entities[eid]?.c);
    const creator = getCreator(eid);
    if ((caller != null && creator === caller) || lic.copy === "yes") continue;
    return {
      ok: false,
      code: "rights",
      blockedBy: eid,
      reason: `${eid} is not copyable by ${caller ?? "caller"} (license.copy is '${lic.copy}')`,
    };
  }
  return { ok: true };
}

const isActorId = (s) => typeof s === "string" && PERSON_ID.test(s);

/** Recursively strip all person `actorId`s (`u-<20|24 base32>`) from a value so `item.json` contains 0 actorIds. */
export function stripActorIds(val) {
  if (typeof val === "string") {
    return isActorId(val) ? null : val;
  }
  if (Array.isArray(val)) {
    const out = [];
    for (const item of val) {
      if (isActorId(item)) continue;
      if (item && typeof item === "object" && !Array.isArray(item) && isActorId(item.person)) continue;
      out.push(stripActorIds(item));
    }
    return out;
  }
  if (val && typeof val === "object") {
    // Strip TargetSpec objects targeting a literal person (`{ person: "u-...", bone? }`)
    if (isActorId(val.person)) return null;
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (isActorId(k)) continue;
      if (isActorId(v)) continue;
      if (v && typeof v === "object" && !Array.isArray(v) && isActorId(v.person)) continue;
      const cleaned = stripActorIds(v);
      if (cleaned !== undefined) out[k] = cleaned;
    }
    return out;
  }
  return val;
}

/** Compute deterministic `itemHash = "sha256:" + sha256(jcs(itemJson))`. */
export function computeItemHash(itemJson) {
  return `sha256:${sha256(jcs(itemJson))}`;
}

/** Collect CAS blob references (`sha256:<64>[.ext]`) and `@world` preset references from a component value. */
function collectRefsAndBlobs(val, blobsMap, presetKeys, worldComps, compName) {
  if (typeof val === "string") {
    const m = SHA256_REF_RE.exec(val);
    if (m) {
      const hash = `sha256:${m[1]}`;
      if (!blobsMap.has(hash)) blobsMap.set(hash, { hash, ext: m[2] ?? "json" });
    }
    const pm = WORLD_PRESET_RE.exec(val);
    if (pm && Object.hasOwn(worldComps, pm[1])) {
      presetKeys.add(pm[1]);
    }
    return;
  }
  if (Array.isArray(val)) {
    for (const x of val) collectRefsAndBlobs(x, blobsMap, presetKeys, worldComps, compName);
    return;
  }
  if (val && typeof val === "object") {
    // Detect preset slugs referenced on material/physics/collider (e.g. material.preset -> @world.material-def:<slug>)
    if (compName === "material" && typeof val.preset === "string" && Object.hasOwn(worldComps, `material-def:${val.preset}`)) {
      presetKeys.add(`material-def:${val.preset}`);
    }
    if ((compName === "physics" || compName === "collider") && typeof val.surface === "string" && Object.hasOwn(worldComps, `surface:${val.surface}`)) {
      presetKeys.add(`surface:${val.surface}`);
    }
    for (const v of Object.values(val)) collectRefsAndBlobs(v, blobsMap, presetKeys, worldComps, compName);
  }
}

/** Rewrite entity IDs inside `rule:<k>` `when` / `do` clauses in addition to `mapRefs`. */
function rewriteRuleRefs(ruleVal, insideSet, keyMap) {
  if (!ruleVal || typeof ruleVal !== "object" || Array.isArray(ruleVal)) return ruleVal;
  const out = clone(ruleVal);
  const remap = (x) => (typeof x === "string" && insideSet.has(x) ? keyMap.get(x) : x);
  const clauses = Array.isArray(out.when) ? out.when : (out.when && typeof out.when === "object" ? [out.when] : []);
  for (const cl of clauses) {
    if (cl && typeof cl === "object" && typeof cl.from === "string") cl.from = remap(cl.from);
  }
  if (Array.isArray(out.do)) {
    for (const act of out.do) {
      if (!act || typeof act !== "object") continue;
      if (typeof act.id === "string") act.id = remap(act.id);
      if (typeof act.target === "string") act.target = remap(act.target);
    }
  }
  return out;
}

/** Ephemeral `item-save { id, name? }` verb implementation.
 *  Preserves `copy-of.key` on copied parts, assigns next free `p<n>` in DFS + `born`-asc order,
 *  rewrites all internal refs via `mapRefs`, strips all `actorId`s, and returns deterministic `itemHash`. */
export function saveItem(w, actor, a) {
  const st = w.state();
  const rootId = a.id;
  if (!rootId || rootId === "@world" || !st.entities[rootId]) {
    refuse("not-found", `no thing called '${rootId}'`, "look lists what's here", { didYouMean: UP.guessEntity(String(rootId ?? ""), st) });
  }
  const copyCheck = checkSubtreeCopyable(w, rootId, actor);
  if (!copyCheck.ok) {
    refuse(copyCheck.code, copyCheck.reason, "only the creator or a thing with license.copy: 'yes' across its entire subtree may be saved", { blockedBy: copyCheck.blockedBy });
  }

  const ids = deterministicSubtree(st, rootId);
  if (ids.length > MAX_ITEM_PARTS) {
    refuse("full", `${rootId} has ${ids.length} parts (max ${MAX_ITEM_PARTS} for a portable item)`, `keep portable items to at most ${MAX_ITEM_PARTS} parts`);
  }

  // Pass 1: preserve existing copy-of.key on copied parts
  const keyMap = new Map();
  const usedKeys = new Set();
  for (const eid of ids) {
    const existingKey = st.entities[eid]?.c?.["copy-of"]?.key;
    if (typeof existingKey === "string" && /^p\d+$/.test(existingKey) && !usedKeys.has(existingKey)) {
      keyMap.set(eid, existingKey);
      usedKeys.add(existingKey);
    }
  }
  // Pass 2: assign next free "p<n>" in pre-order DFS + born-asc order
  let nextN = 0;
  for (const eid of ids) {
    if (keyMap.has(eid)) continue;
    while (usedKeys.has(`p${nextN}`)) nextN++;
    const key = `p${nextN}`;
    keyMap.set(eid, key);
    usedKeys.add(key);
    nextN++;
  }

  const insideSet = new Set(ids);
  const worldComps = st.entities["@world"]?.c ?? {};
  const blobsMap = new Map();
  const presetKeys = new Set();

  const parts = ids.map((eid) => {
    const orig = st.entities[eid].c;
    const c = clone(orig);
    delete c["copy-of"];
    delete c.lock;
    delete c["object-root"];
    for (const k of Object.keys(c)) {
      if (c[k] === REDACTED) delete c[k];
    }
    if (eid === rootId) {
      delete c.parent;
      if (c.transform && typeof c.transform === "object") {
        c.transform = { ...c.transform, pos: [0, 0, 0] };
      }
    } else if (c.parent && typeof c.parent === "object") {
      c.parent = { ...c.parent, to: keyMap.get(c.parent.to) };
    }
    for (const k of Object.keys(c)) {
      if (k === "parent" || k === "copy-of") continue;
      if (k === "captioners") { delete c[k]; continue; }
      const r = mapRefs(k, c[k], (x) => (insideSet.has(x) ? keyMap.get(x) : null));
      if (r.value === undefined) { delete c[k]; continue; }
      let v = r.value;
      if (k.startsWith("rule:")) v = rewriteRuleRefs(v, insideSet, keyMap);
      v = stripActorIds(v);
      if (v === null || v === undefined) { delete c[k]; continue; }
      const req = defOf(k)?.required;
      if (Array.isArray(req) && v && typeof v === "object" && !Array.isArray(v) && req.some((f) => v[f] === undefined)) {
        delete c[k];
        continue;
      }
      c[k] = v;
      collectRefsAndBlobs(v, blobsMap, presetKeys, worldComps, k);
    }
    return { key: keyMap.get(eid), components: c };
  });

  const presets = {};
  for (const pk of [...presetKeys].sort()) {
    const pv = stripActorIds(clone(worldComps[pk]));
    if (pv !== null && pv !== undefined) {
      presets[pk] = pv;
      collectRefsAndBlobs(pv, blobsMap, new Set(), worldComps, pk);
    }
  }

  const blobs = [...blobsMap.values()]
    .sort((x, y) => (x.hash < y.hash ? -1 : x.hash > y.hash ? 1 : 0))
    .map(({ hash, ext }) => {
      let bytes = 0;
      if (typeof w.getBlob === "function") {
        try {
          const b = w.getBlob(hash);
          const raw = typeof b === "string" ? b : JSON.stringify(b);
          bytes = new TextEncoder().encode(raw).length;
        } catch {
          bytes = 0;
        }
      }
      return { hash, ext, bytes };
    });

  const itemJson = {
    format: ITEM_FORMAT,
    v: ITEM_VERSION,
    root: keyMap.get(rootId),
    parts,
    ...(Object.keys(presets).length ? { presets } : {}),
    blobs,
  };
  const itemHash = computeItemHash(itemJson);
  const rootLic = licenseOf(st.entities[rootId].c);
  const noteJson = {
    itemHash,
    name: typeof a.name === "string" && a.name.trim() ? a.name.trim() : (st.entities[rootId].c.label ?? rootId),
    license: rootLic,
    exportedAt: new Date(w.now()).toISOString(),
  };

  return { ok: true, recorded: false, itemHash, itemJson, noteJson };
}

/** Validate `itemJson` shape and return normalized object (resolving a `sha256:...` hash via `w.getBlob` if given). */
function resolveItemInput(w, rawItem) {
  let item = rawItem;
  if (typeof item === "string" && /^sha256:[0-9a-f]{64}$/.test(item)) {
    try { item = w.getBlob(item); } catch { refuse("not-found", `no item blob '${rawItem}'`, "upload the item or pass itemJson directly"); }
  }
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    refuse("shape", "item-place needs an item object (or sha256:<64> hash)", "pass the itemJson returned by item-save");
  }
  if (item.format !== ITEM_FORMAT || item.v !== ITEM_VERSION || !Array.isArray(item.parts) || item.parts.length === 0) {
    refuse("shape", `item must have format '${ITEM_FORMAT}', v: ${ITEM_VERSION}, and a non-empty parts array`, "save an item with item-save first");
  }
  if (item.parts.length > MAX_ITEM_PARTS) {
    refuse("full", `item has ${item.parts.length} parts (max ${MAX_ITEM_PARTS})`, `keep portable items to at most ${MAX_ITEM_PARTS} parts`);
  }
  if (typeof item.root !== "string" || !item.parts.some((p) => p?.key === item.root)) {
    refuse("shape", `item.root '${item.root}' does not match any part key`, "check item.root and item.parts");
  }
  return item;
}

/** Build ops for `item-place { item, pos?, yaw?, parent?, keepScripts?, keepWorldRules? }`. */
export function buildItemPlace(ctx, a, w) {
  const st = ctx.st;
  const actor = ctx.actor;

  // 1. Rights checks
  if (!may(st, actor, "build")) {
    refuse("rights", "placing an item requires the 'build' permission", "ask a builder or owner");
  }
  if (a.keepScripts === true && !may(st, actor, "scripts")) {
    refuse("rights", "keepScripts: true requires the 'scripts' permission", "omit keepScripts (scripts will be stripped) or ask someone with scripts rights");
  }
  if (a.keepWorldRules === true && !may(st, actor, "editWorld")) {
    refuse("rights", "keepWorldRules: true requires the 'editWorld' permission", "omit keepWorldRules (world rules will be stripped) or ask an owner/editor");
  }

  const itemJson = resolveItemInput(w, a.item);

  // 2. Validate parent / pos / yaw
  if (a.parent !== undefined) {
    if (typeof a.parent !== "string" || a.parent === "@world" || !st.entities[a.parent]) {
      refuse("not-found", `no parent thing called '${a.parent}'`, "omit parent or pass an existing thing id", { didYouMean: UP.guessEntity(String(a.parent ?? ""), st, false) });
    }
  }
  if (a.pos !== undefined && !(Array.isArray(a.pos) && a.pos.length === 3 && a.pos.every(Number.isFinite))) {
    refuse("shape", "pos must be [x, y, z] finite numbers", "e.g. pos: [0, 0, 0]");
  }
  if (a.yaw !== undefined && !Number.isFinite(a.yaw)) {
    refuse("shape", "yaw must be a finite number (radians)", "e.g. yaw: 0");
  }

  // 3. Check missing CAS blobs
  const missingBlobs = [];
  for (const b of itemJson.blobs ?? []) {
    const h = typeof b === "string" ? b : b?.hash;
    if (typeof h !== "string" || !h) continue;
    let found = false;
    if (typeof w.getBlob === "function") {
      try { w.getBlob(h); found = true; } catch { found = false; }
    }
    if (!found) missingBlobs.push(h);
  }
  if (missingBlobs.length) {
    refuse("needs", `missing ${missingBlobs.length} CAS blob(s): ${missingBlobs.slice(0, 4).join(", ")}`,
      "upload the missing blobs via POST /api/blobs before placing this item", { missingBlobs });
  }

  // 4. Compute deterministic itemHash & mint entity IDs
  const itemHash = computeItemHash(itemJson);
  const keyToId = new Map();
  const used = new Set();
  for (const p of itemJson.parts) {
    if (!p || typeof p.key !== "string" || !p.components || typeof p.components !== "object") {
      refuse("shape", "each item part must be {key, components}", "check item.parts");
    }
    if (!keyToId.has(p.key)) {
      const id = UP.mint(st, used);
      used.add(id);
      keyToId.set(p.key, id);
    }
  }
  const rootId = keyToId.get(itemJson.root);

  // 5. Copy-Inline colliding @world presets onto the unpacked root
  const worldComps = st.entities["@world"]?.c ?? {};
  const inlinedPresets = {};
  const inlinedKeys = [];
  if (itemJson.presets && typeof itemJson.presets === "object" && !Array.isArray(itemJson.presets)) {
    for (const [rawKey, presetVal] of Object.entries(itemJson.presets)) {
      const compKey = rawKey.startsWith("@world.") ? rawKey.slice(7) : rawKey;
      // Strip @world rules unless keepWorldRules: true
      if (compKey.startsWith("rule:") && a.keepWorldRules !== true) continue;
      const existing = worldComps[compKey];
      const collides = existing !== undefined && jcs(existing) !== jcs(presetVal);
      if (collides || existing === undefined) {
        inlinedPresets[compKey] = clone(presetVal);
        inlinedKeys.push(compKey);
      }
    }
  }

  // 6. Build createOps for every part, rebinding internal refs & stamping copy-of
  const ops = [];
  const partKeysSet = new Set(keyToId.keys());
  for (const p of itemJson.parts) {
    const id = keyToId.get(p.key);
    const c = clone(p.components);

    // Strip scripts unless keepScripts: true
    if (a.keepScripts !== true) {
      for (const k of Object.keys(c)) {
        if (k.startsWith("script:")) delete c[k];
      }
    }

    if (p.key === itemJson.root) {
      if (a.parent !== undefined) c.parent = { to: a.parent };
      else delete c.parent;
      const atPatch = {
        ...(a.pos !== undefined ? { pos: a.pos } : {}),
        ...(a.yaw !== undefined ? { yaw: a.yaw } : {}),
      };
      c.transform = UP.resolve(ctx, id, "transform", { ...(c.transform ?? {}), ...atPatch });
      if (inlinedKeys.length) {
        c[INLINED_PRESETS_COMP] = inlinedPresets;
      }
    } else if (c.parent && typeof c.parent === "object" && keyToId.has(c.parent.to)) {
      c.parent = { ...c.parent, to: keyToId.get(c.parent.to) };
    }

    // Rebind all internal refs via mapRefs (and rule when/do refs)
    for (const k of Object.keys(c)) {
      if (k === "parent" || k === "copy-of" || k === INLINED_PRESETS_COMP) continue;
      const r = mapRefs(k, c[k], (x) => (keyToId.has(x) ? keyToId.get(x) : null));
      if (r.value === undefined) { delete c[k]; continue; }
      c[k] = k.startsWith("rule:") ? rewriteRuleRefs(r.value, partKeysSet, keyToId) : r.value;
    }

    c["copy-of"] = { from: itemHash, key: p.key };
    if (objectsOn(w) && p.key === itemJson.root && c.socket === undefined) {
      c["object-root"] = {};
    }
    ops.push(...createOps(id, c));
    ctx.refs.add(id);
  }

  ctx.reply = {
    id: rootId,
    itemHash,
    parts: itemJson.parts.length,
    ...(inlinedKeys.length ? { inlinedPresets: inlinedKeys.sort() } : {}),
  };
  return ops;
}
