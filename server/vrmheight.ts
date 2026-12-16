import * as THREE from "three";
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { glbJson, rigMath, GLB_MAX_JSON } from "../shared/rig.js";
import { CONTACT_POINTS, FAIL_CLOSED_BODY_BOUNDS, bodyProfileFromGltf, type BodyBounds, type ContactPoint } from "../shared/contact.js";
import { resolveLibFile } from "./libfile.ts";

const { stature, contactAnchorCtxForGltf } = rigMath(THREE);
type VrmInfo = { v: string; h: number | null; contacts: Record<string, ContactPoint> | null; bounds: BodyBounds | null };
const memo = new Map<string, VrmInfo>();

function headerAndJson(file: string): Uint8Array {
  const fd = openSync(file, "r");
  try {
    const head = new Uint8Array(20);
    readSync(fd, head, 0, 20, 0);
    const len = new DataView(head.buffer).getUint32(12, true);
    if (len > GLB_MAX_JSON) throw new Error("JSON chunk past GLB_MAX_JSON");
    const buf = new Uint8Array(20 + len);
    buf.set(head);
    readSync(fd, buf, 20, len, 20);
    return buf;
  } finally { closeSync(fd); }
}

function infoFor(file: string, v: string): VrmInfo {
  const hit = memo.get(file);
  if (hit?.v === v) return hit;
  let h: number | null = null;
  let contacts: Record<string, ContactPoint> | null = null;
  let bounds: BodyBounds | null = null;
  try {
    const g = glbJson(headerAndJson(file));
    try { h = stature(g); } catch { h = null; }
    try { const prof = bodyProfileFromGltf(g, contactAnchorCtxForGltf(g)); contacts = prof.contacts; bounds = prof.bounds; }
    catch { contacts = Object.create(null); bounds = FAIL_CLOSED_BODY_BOUNDS; }
  } catch (e) {
    if (typeof (e as { code?: unknown }).code === "string") return { v, h: null, contacts: Object.create(null), bounds: FAIL_CLOSED_BODY_BOUNDS };
    h = null; contacts = Object.create(null); bounds = FAIL_CLOSED_BODY_BOUNDS;
  }
  const entry: VrmInfo = { v, h, contacts, bounds };
  memo.set(file, entry);
  return entry;
}

/** The file's stature in metres, or null (no humanoid head, not a GLB, or unreadable just now). `v`: the roster's version stamp, so a re-export is read again. */
export function vrmHeightFor(file: string, v: string): number | null {
  return infoFor(file, v).h;
}

/** Authoritative contact points advertised by a body asset file (`extras.eidoverse.contacts`, humanoid defaults, or bounds fallback), cached by `(file, v)`. */
export function avatarContactsFor(file: string, v: string): Record<string, ContactPoint> | null {
  return infoFor(file, v).contacts;
}

/** Authoritative body profile (contacts + local coordinate extent) read from a body asset file, cached by `(file, v)`. */
export function avatarProfileFor(file: string, v: string): { contacts: Record<string, ContactPoint> | null; bounds: BodyBounds | null } {
  const info = infoFor(file, v);
  return { contacts: info.contacts, bounds: info.bounds };
}

/** Resolve an avatar library path to its body's authoritative contacts and local extent.
 *  - When no library file exists on disk at all (e.g., minimal test harness without `EIDOVERSE_DIR`), falls back to the 27 humanoid defaults.
 *  - When the file exists in the library but is corrupt or unreadable just now, fails closed to an empty contact map (never resurrecting hidden defaults). */
export function bodyProfileForAvatarPath(avatarPath: string | null | undefined, versionHint?: string): { contacts: Record<string, ContactPoint>; bounds: BodyBounds | null } {
  if (!avatarPath) return { contacts: CONTACT_POINTS, bounds: null };
  const file = resolveLibFile(avatarPath);
  if (!file) return { contacts: CONTACT_POINTS, bounds: null };
  try {
    const st = statSync(file);
    const ver = versionHint ? `${st.mtimeMs}:${st.size}:${versionHint}` : `${st.mtimeMs}:${st.size}`;
    const info = infoFor(file, ver);
    if (!info.contacts) return { contacts: Object.create(null), bounds: FAIL_CLOSED_BODY_BOUNDS };
    return { contacts: info.contacts, bounds: info.bounds };
  } catch {
    return { contacts: Object.create(null), bounds: FAIL_CLOSED_BODY_BOUNDS };
  }
}

export function contactsForAvatarPath(avatarPath: string | null | undefined, versionHint?: string): Record<string, ContactPoint> {
  return bodyProfileForAvatarPath(avatarPath, versionHint).contacts;
}
