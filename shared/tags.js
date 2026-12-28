// shared/tags.js — Entity tag grammar and limits. Pure JS: zero Node/DOM dependencies.

/** Entity tag grammar: lowercase alphanumeric start, then a-z, 0-9, ':', '-', up to 32 chars. */
export const TAG_RE = /^[a-z0-9][a-z0-9:-]{0,31}$/;

export const MAX_TAGS = 16;

export function isValidTag(tag) {
  return typeof tag === "string" && TAG_RE.test(tag);
}
