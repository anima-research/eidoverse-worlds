// shared/tags.js — Tag grammar, @person:<id>/tags.value (with single-team invariant),
// wildcard tag matching ("team:*"), and role-or-tag `who` matching.
// Pure JS: zero Node/DOM dependencies.

import { RANK } from "./protocol/roles.js";
import { isIdentity } from "./protocol/fold.js";

/** Entity & person tag grammar: lowercase alphanumeric start, then a-z, 0-9, ':', '-', up to 32 chars. */
export const TAG_RE = /^[a-z0-9][a-z0-9:-]{0,31}$/;

/** Trigger tag pattern grammar: either an exact tag or a prefix wildcard ending in ":*" (e.g. "team:*"). */
export const TAG_WILDCARD_RE = /^[a-z0-9][a-z0-9:-]{0,29}:\*$/;

export const MAX_TAGS = 16;
export const MAX_TRIGGER_TAGS = 8;

export function isValidTag(tag) {
  return typeof tag === "string" && TAG_RE.test(tag);
}

export function isValidTagPattern(pat) {
  return typeof pat === "string" && (TAG_RE.test(pat) || TAG_WILDCARD_RE.test(pat));
}

export function personTagsAddress(actorId) {
  return `@person:${actorId}/tags.value`;
}

/** Read the current tag list for `actorId` from `w.play`. */
export function getPersonTags(play, actorId) {
  if (!play || !actorId) return [];
  const v = play.get?.(personTagsAddress(actorId))?.value;
  return Array.isArray(v) ? v.slice() : [];
}

/** Extract the team slug (e.g. "red" from "team:red") from a tag list or from `(play, actorId)`. */
export function getPersonTeam(playOrTags, actorId = null) {
  const tags = Array.isArray(playOrTags) || playOrTags instanceof Set
    ? playOrTags
    : getPersonTags(playOrTags, actorId);
  for (const t of tags) {
    if (typeof t === "string" && t.startsWith("team:") && t.length > 5) return t.slice(5);
  }
  return null;
}

/** Add `tag` to `@person:<actorId>/tags.value` (`keep: "live"`, `<= 16` tags).
 *  Enforces the single-team invariant: adding `"team:<slug>"` replaces any existing `"team:*"` tag.
 *  Tracks tag setter provenance on `play._tagSetters` so gates only trust tags set by authorized editors. */
export function setPersonTag(play, actorId, tag, opts = {}) {
  if (!play) return { ok: false, code: "no-play", reason: "no play store" };
  if (!isIdentity(actorId)) return { ok: false, code: "shape", reason: `invalid actorId '${actorId}'` };
  if (!isValidTag(tag)) {
    return { ok: false, code: "shape", reason: `invalid tag '${tag}' (must match ${TAG_RE.source})` };
  }

  const cur = getPersonTags(play, actorId);
  const isTeam = tag.startsWith("team:");
  const setters = (play._tagSetters ??= new Map());
  const filtered = [];
  for (const t of cur) {
    if (isTeam && t.startsWith("team:")) {
      setters.delete(`${actorId}\0${t}`);
      continue;
    }
    filtered.push(t);
  }

  if (filtered.includes(tag)) {
    if (opts.setter !== undefined) setters.set(`${actorId}\0${tag}`, opts.setter);
    if (filtered.length === cur.length) {
      return { ok: true, changed: false, tags: filtered };
    }
  } else {
    filtered.push(tag);
  }

  if (filtered.length > MAX_TAGS) {
    return { ok: false, code: "bounds", reason: `person '${actorId}' already has ${MAX_TAGS} tags (limit ${MAX_TAGS})` };
  }

  if (opts.setter !== undefined) setters.set(`${actorId}\0${tag}`, opts.setter);
  const { setter: _s, ...playOpts } = opts;
  const { changed } = play.set(personTagsAddress(actorId), filtered, {
    actor: null,
    keep: "live",
    seenBy: "everyone",
    ...playOpts,
  });
  return { ok: true, changed, tags: filtered };
}

/** Return who set `tag` on `actorId` (or null if unset / system-set). */
export function getTagSetter(play, actorId, tag) {
  return play?._tagSetters?.get(`${actorId}\0${tag}`) ?? null;
}

/** Remove `tag` (or `"team:*"` to clear any team tag) from `@person:<actorId>/tags.value`.
 *  If `opts.canRemove` is provided, only removes tags for which `canRemove(tag, setter)` is true. */
export function removePersonTag(play, actorId, tag, opts = {}) {
  if (!play) return { ok: false, code: "no-play", reason: "no play store" };
  if (!isIdentity(actorId)) return { ok: false, code: "shape", reason: `invalid actorId '${actorId}'` };
  if (!isValidTagPattern(tag)) {
    return { ok: false, code: "shape", reason: `invalid tag '${tag}'` };
  }

  const cur = getPersonTags(play, actorId);
  const setters = play._tagSetters;
  const next = cur.filter((t) => {
    if (!matchesTagPattern([t], tag)) return true;
    const setter = setters?.get(`${actorId}\0${t}`) ?? null;
    if (typeof opts.canRemove === "function" && !opts.canRemove(t, setter)) return true;
    setters?.delete(`${actorId}\0${t}`);
    return false;
  });
  if (next.length === cur.length) return { ok: true, changed: false, tags: cur };

  const addr = personTagsAddress(actorId);
  if (next.length === 0) {
    play.del(addr, null);
    return { ok: true, changed: true, tags: [] };
  }
  const { canRemove: _cr, ...playOpts } = opts;
  const { changed } = play.set(addr, next, { actor: null, keep: "live", seenBy: "everyone", ...playOpts });
  return { ok: true, changed, tags: next };
}

/** Delete `@person:<actorId>/tags.value` from `w.play` (or only removable tags if `canRemove` is provided). */
export function clearPersonTags(play, actorId, opts = {}) {
  if (!play || !actorId) return false;
  const setters = play._tagSetters;
  if (typeof opts.canRemove === "function") {
    const cur = getPersonTags(play, actorId);
    const next = cur.filter((t) => {
      const setter = setters?.get(`${actorId}\0${t}`) ?? null;
      if (!opts.canRemove(t, setter)) return true;
      setters?.delete(`${actorId}\0${t}`);
      return false;
    });
    if (next.length === cur.length) return false;
    if (next.length === 0) return play.del(personTagsAddress(actorId), null);
    play.set(personTagsAddress(actorId), next, { actor: null, keep: "live", seenBy: "everyone" });
    return true;
  }
  if (setters) {
    for (const t of getPersonTags(play, actorId)) setters.delete(`${actorId}\0${t}`);
  }
  return play.del(personTagsAddress(actorId), null);
}

/** Does `tags` match `pat` (exact match or prefix wildcard ending in ":*", e.g. "team:*")? */
export function matchesTagPattern(tags, pat) {
  if (!tags || typeof pat !== "string" || pat.length === 0) return false;
  if (pat.endsWith(":*")) {
    const prefix = pat.slice(0, -1); // includes trailing ':'
    for (const t of tags) {
      if (typeof t === "string" && t.startsWith(prefix) && t.length > prefix.length) return true;
    }
    return false;
  }
  for (const t of tags) {
    if (t === pat) return true;
  }
  return false;
}

/** Does `tags` match at least one pattern in `patterns`? Empty/absent `patterns` matches everything. */
export function matchesAnyTagPattern(tags, patterns) {
  if (!Array.isArray(patterns) || patterns.length === 0) return true;
  for (const pat of patterns) {
    if (matchesTagPattern(tags, pat)) return true;
  }
  return false;
}

/** Check whether an actor with `(actorRole, personTags)` satisfies `who` (role id, `{ permission }`, `{ roles }`,
 *  or `"tag:<pattern>"` such as `"tag:team:red"` or `"tag:team:*"`). */
export function matchesWho(who, actorRole, personTags = [], opts = {}) {
  if (who === undefined || who === null) return true;
  if (typeof who === "string") {
    if (who.startsWith("tag:")) {
      const pat = who.slice(4);
      return matchesTagPattern(personTags ?? [], pat);
    }
    if (typeof opts.admitsRole === "function") return opts.admitsRole(who);
    if (actorRole === "owner") return true;
    const req = RANK[who];
    const have = RANK[actorRole];
    if (req === undefined || have === undefined) return false;
    return have >= req;
  }
  if (typeof who === "object") {
    if (actorRole === "owner") return true;
    if (Array.isArray(who.roles)) return typeof actorRole === "string" && who.roles.includes(actorRole);
    if (typeof who.permission === "string") return opts.can?.[who.permission] === true;
  }
  return false;
}
