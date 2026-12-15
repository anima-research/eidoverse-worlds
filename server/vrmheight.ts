import * as THREE from "three";
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { glbJson, rigMath, GLB_MAX_JSON } from "../shared/rig.js";
import { CONTACT_POINTS, contactsFromGltf, type ContactPoint } from "../shared/contact.js";
import { resolveLibFile } from "./libfile.ts";

const { stature } = rigMath(THREE);
type VrmInfo = { v: string; h: number | null; contacts: Record<string, ContactPoint> | null };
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
  try {
    const g = glbJson(headerAndJson(file));
    try { h = stature(g); } catch { h = null; }
    try { contacts = contactsFromGltf(g); } catch { contacts = null; }
  } catch (e) {
    if (typeof (e as { code?: unknown }).code === "string") return { v, h: null, contacts: null };
    h = null; contacts = null;
  }
  const entry: VrmInfo = { v, h, contacts };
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

/** Resolve an avatar library path to its body's authoritative contact points (falling back to the 27 default humanoid `CONTACT_POINTS` when the asset file isn't on disk, e.g. in mock tests). */
export function contactsForAvatarPath(avatarPath: string | null | undefined): Record<string, ContactPoint> {
  if (!avatarPath) return CONTACT_POINTS;
  const file = resolveLibFile(avatarPath);
  if (!file) return CONTACT_POINTS;
  try {
    const st = statSync(file);
    return avatarContactsFor(file, `${st.mtimeMs}:${st.size}`) ?? CONTACT_POINTS;
  } catch {
    return CONTACT_POINTS;
  }
}
