import * as THREE from "three";
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { glbJson, rigMath, GLB_MAX_JSON } from "../shared/rig.js";
import { CONTACT_POINTS, FAIL_CLOSED_BODY_BOUNDS, bodyProfileFromGltf, type BodyBounds, type ContactPoint } from "../shared/contact.js";
import { bodyTagsFromGltf, advertisedReachNames, taggedBodyMeshHeight } from "../shared/body-tags.js";
import { resolveLibFile } from "./lib-file.ts";

const { stature, contactAnchorCtxForGltf } = rigMath(THREE);
type VrmInfo = { v: string; h: number | null; meshHeight: number | null; contacts: Record<string, ContactPoint>; bounds: BodyBounds | null; reachLimbs: Set<string>; chains: Record<string, unknown> | null };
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
  let meshHeight: number | null = null;
  let contacts: Record<string, ContactPoint> = Object.create(null);
  let bounds: BodyBounds | null = FAIL_CLOSED_BODY_BOUNDS;
  let reachLimbs: Set<string> = new Set();
  let chains: Record<string, unknown> | null = null;
  let transient = false;
  try {
    const g = glbJson(headerAndJson(file));
    try { h = stature(g); } catch { h = null; }
    try { const prof = bodyProfileFromGltf(g, contactAnchorCtxForGltf(g)); contacts = prof.contacts; bounds = prof.bounds; }
    catch { /* fail closed with empty contacts + FAIL_CLOSED_BODY_BOUNDS */ }
    let bt: ReturnType<typeof bodyTagsFromGltf> | null = null;
    try {
      bt = bodyTagsFromGltf(g);
      if (bt.ok) { reachLimbs = new Set(advertisedReachNames(bt)); chains = bt.chains ?? null; }
    } catch { reachLimbs = new Set(); }
    meshHeight = taggedBodyMeshHeight(bt, bounds?.meshBox);
  } catch (e) {
    transient = typeof (e as { code?: unknown }).code === "string";
  }
  const entry: VrmInfo = { v, h, meshHeight, contacts, bounds, reachLimbs, chains };
  if (!transient) memo.set(file, entry);
  return entry;
}

/** The file's stature in metres, or null (no humanoid head, not a GLB, or unreadable just now). `v`: the roster's version stamp, so a re-export is read again. */
export function vrmHeightFor(file: string, v: string): number | null {
  return infoFor(file, v).h;
}

/** Mesh-bounds standing height estimate for an explicitly tagged non-humanoid body (last fallback after defs, humanoid stature, and posted height), or null. */
export function taggedMeshHeightFor(file: string, v: string): number | null {
  return infoFor(file, v).meshHeight;
}

/** Authoritative body profile (contacts + local coordinate extent) read from a body asset file, cached by `(file, v)`. */
export function avatarProfileFor(file: string, v: string): { contacts: Record<string, ContactPoint>; bounds: BodyBounds | null } {
  const info = infoFor(file, v);
  return { contacts: info.contacts, bounds: info.bounds };
}

/** Resolve an avatar library path to its body's authoritative contacts and local extent.
 *  - When no library file exists on disk at all (e.g., minimal test harness without `EIDOVERSE_DIR`), falls back to the 27 humanoid defaults.
 *  - When the file exists in the library but is corrupt or unreadable just now, fails closed to an empty contact map (never resurrecting hidden defaults). */
export function bodyProfileForAvatarPath(avatarPath: string | null | undefined, versionHint?: string): { contacts: Record<string, ContactPoint>; bounds: BodyBounds | null; reachLimbs: Set<string> | null; chains?: Record<string, unknown> | null } {
  if (!avatarPath) return { contacts: CONTACT_POINTS, bounds: null, reachLimbs: null };
  const file = resolveLibFile(avatarPath);
  if (!file) return { contacts: CONTACT_POINTS, bounds: null, reachLimbs: null };
  try {
    const st = statSync(file);
    const ver = versionHint ? `${st.mtimeMs}:${st.size}:${versionHint}` : `${st.mtimeMs}:${st.size}`;
    const info = infoFor(file, ver);
    return { contacts: info.contacts, bounds: info.bounds, reachLimbs: info.reachLimbs, chains: info.chains };
  } catch {
    return { contacts: Object.create(null), bounds: FAIL_CLOSED_BODY_BOUNDS, reachLimbs: new Set() };
  }
}
