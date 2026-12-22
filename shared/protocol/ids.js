const B32 = "abcdefghijklmnopqrstuvwxyz234567";
const rand = (n) => { const b = new Uint8Array(n); globalThis.crypto.getRandomValues(b); return b; };
/** 26 random base32 characters (130 bits). */
export function randomPart() { const b = rand(26); let s = ""; for (const x of b) s += B32[x & 31]; return s; }
/** A fresh entity id: 26 base32 characters, nothing else (any argument is ignored: an id carries no word). */
export function mintId() { return randomPart(); }
/** What a minted id looks like (mintId): no one's word, so a reply reads one as an id wherever it stands (perceive.js). */
export const MINTED = /^[a-z2-7]{26}$/;
/** A request-local placeholder for an id the authority will mint ('$table'; JSON:API's lid): written where a create's id
 *  goes, and anywhere in the same request that refers to that thing; the reply maps each one to the id it became. */
export const PLACEHOLDER = /^\$[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/;
export const isPlaceholder = (x) => typeof x === "string" && PLACEHOLDER.test(x);
/** The shape of a person's identity (server/directory.ts): an entity may never wear it, so a reference is never ambiguous. */
export const PERSON_ID = /^u-[a-z2-7]{20}(?:[a-z2-7]{4})?$/;
