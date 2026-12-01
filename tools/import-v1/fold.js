import { foldSkyEntry } from './frozen/forecast.js';
import { normalizeCaptionArgs, captionRefusal, foldCaption } from './frozen/captions.js';
import { qNorm, qFromYaw, qMul, qRotate, qHeading, qWithHeading } from './frozen/rot.js';
import { blueprintHash } from './frozen/blueprint.js';

// Orientation (PROTOCOL §9 amendment): `q` is the whole truth when
// present and `yaw` is always its heading, so yaw-only readers stay correct
// about which way a thing faces. A verb carrying only `yaw` is the friendly
// subset — "turn it about Y". Nothing yaw-only ever grows a q, so every log
// written before q existed folds byte-identically.
function setQ(ent, q) {
  const n = qNorm(q);
  if (!n) return;
  ent.q = n;
  ent.yaw = qHeading(n);
}
function orient(a) {
  const q = qNorm(a.q);
  return q ? { yaw: qHeading(q), q } : { yaw: a.yaw ?? 0 };
}
function reorient(ent, a) {
  if (qNorm(a.q)) return setQ(ent, a.q);
  if (a.yaw == null) return;
  if (ent.q && Number.isFinite(a.yaw)) { ent.q = qWithHeading(ent.q, a.yaw) ?? ent.q; }
  ent.yaw = a.yaw;
}

function bornOf(prev, kind, a, e) {
  const seq = e.seq ?? e.ts;
  if (!prev) return seq;
  const same = kind === "light" ? prev.kind === "light" : (prev.kind !== "light" && (prev.lib ?? null) === (a.lib ?? null));
  return same && prev.born != null ? prev.born : seq;
}

/**
 * One log entry: the unit of world history (PROTOCOL.md §1).
 * @typedef {{ seq: number, ts: number, actor: string, verb: string,
 *             args: Record<string, unknown> }} LogEntry
 */

/**
 * A runtime script binding, folded from `behavior` / `bstate` entries. The
 * script BYTES live in the content-addressed store; this holds the binding
 * (src, attach, caps, knobs, author) plus the script's persisted kv
 * (`state`). The sequencer's richer view is server/behaviors.ts BehaviorRec —
 * same runtime shape.
 * @typedef {{ src: string, runtime?: "client", attach?: string,
 *             caps?: unknown, knobs?: unknown, author: string, ts: number,
 *             state?: Record<string, unknown> }} BehaviorBinding
 */

/**
 * The world as it IS, rather than everything that ever happened to it.
 *
 * A log is history and grows forever — that is the point of it, and it is why
 * a world is forkable and re-filmable. But replaying all of history to show
 * someone a room is the wrong cost: joining should scale with how much is in
 * the world now, not with how long the world has existed.
 *
 * So this is a DERIVED CACHE, never a source of truth. Delete every snapshot
 * file and the worlds are identical after the next boot, just slower to load.
 * Nothing here is allowed to be information the log does not contain.
 *
 * @typedef {object} WorldState
 * @property {Record<string, {
 *   kind?: "light", pos: number[], actor: string, ts: number,
 *   placer?: { id: string, sub?: string },   // the creation's principal (server-stamped; immutable; guard matches on it)
 *   lib?: string, yaw?: number, scale?: number,
 *   q?: number[],   // full orientation [x,y,z,w] when it is more than a yaw; yaw is then its heading
 *   collide?: string,
 *   color?: number, intensity?: number, range?: number,
 *   keep?: boolean, day?: false,
 *   comp?: Record<string, unknown>,
 *   parent?: { to: string, slot?: string, offset?: number[], yaw?: number, q?: number[] },
 * }>} entities
 *   Things, lights and Empties, one flat id namespace. An Empty is a spawn
 *   with no `lib`: neither `lib` nor `kind` is on its record. A Light may
 *   also be a component (`comp.light`) on any entity, and a Collider
 *   `comp.collider` — both fold blindly like every comp (shared/components.js
 *   reads them). `keep` (lights) = first claim
 *   on a casting slot, never governor-shed; `day: false` (lights) = burns
 *   at noon, opted out of the time-of-day cycle. `comp` is the generic bag,
 *   written by `comp` verbs and folded BLINDLY — the fold never learns what a
 *   component means; meaning lives in evaluators (motion, sockets,
 *   reactions, …), so a new component type is evaluator code + emitted
 *   verbs, zero fold changes. `parent` is scene-graph attachment: this
 *   entity rides another (cargo on a truck, a lantern on a swing), transform
 *   parent-relative.
 * @property {Record<string, { to: string, slot?: string, offset?: number[],
 *   yaw?: number }>} [mounts]
 *   Attachments of non-entity bodies (avatars) — an occupant on a swing seat, a
 *   passenger on a deck. Same shape as entity.parent, keyed by principal.
 * @property {{ sim: string, tickMs: number, ts: number, seq: number }} [epoch]
 *   The active deterministic-sim epoch (dialect 3, PROTOCOL_v2 §3). `ts` is
 *   the tick-0 anchor — preserved through snapshot rehydration, or every
 *   joiner would disagree about what tick it is.
 * @property {Record<string, unknown> | null} terrain
 * @property {Record<string, unknown> | null} grass
 * @property {(Record<string, unknown> & { ts?: number }) | null} sky
 * @property {{ name: string, path: string }[]} assets
 * @property {{ actor: string, text: string, ts: number, seq: number }[]} recentChat
 *   A little conversational context for arrivals. NOT the chat archive — the
 *   log holds that. seq is carried so a joiner can tell which of these the
 *   TAIL will also deliver — state and tail overlap whenever a world has not
 *   folded recently, and without it every such message renders twice.
 * @property {number} chatTotal
 *   Everything ever said here, so a joiner can be told that what it is
 *   looking at is a window and not the whole conversation.
 * @property {Record<string, { role: "owner" | "builder" | "visitor" | "spectator" | "none",
 *   gen?: boolean, fly?: boolean, sub?: string, until?: number }>} roles
 *   Per-world permissions, fed by owner-authored `grant` verbs in the log —
 *   event-sourced like everything else, so roles replay, fold, and audit.
 *   A world with NO owner in this map is OPEN (everyone builds — the
 *   pre-permissions behaviour, and what a scratch world should be). The
 *   moment an owner exists, unlisted ids are visitors. `gen` is the spend
 *   capability: bringing NEW assets into the world's vocabulary (the `asset`
 *   verb — where Orrery generations land). `fly` is the flight capability:
 *   orthogonal to the ladder like `gen`, but default-off in EVERY world
 *   including open ones — an owner grants it deliberately or nobody has it.
 *   `sub` binds the grant to a durable subject: when present, only that sub
 *   wears it. `until` (epoch ms) ends the record: past it, the record is
 *   read as absent and its holder falls back to the wildcard `*`. The fold
 *   only RECORDS the instant — the clock is the reader's (rightsIn's `now`),
 *   so replay stays deterministic. Owner records and `*` never carry one.
 * @property {Record<string, { by: string, ts: number, reason?: string,
 *   sub?: string }>} [bans]
 *   Per-world bans, fed by owner-authored `ban`/`unban` verbs in the log —
 *   event-sourced like roles, so a ban replays, folds, audits, and rides a
 *   fork. Keyed by lowercased display id; `sub` (when the target was present
 *   to be identified at ban time) makes the ban survive a rename. Optional
 *   because snapshots from before this verb lack the map.
 * @property {Record<string, BehaviorBinding>} [behaviors]
 *   Runtime scripts bound into this world by `behavior` entries.
 * @property {Record<string, { record: object, by: string, ts: number }>} [blueprints]
 *   The world's blueprint store (design §3; PROTOCOL §4.1): every record a
 *   `blueprint` entry published, keyed by its content hash — recomputed here,
 *   so a hand-edited log cannot file a record under a name that is not its
 *   own. Append-only: nothing unpublishes, so every record a copy names stays
 *   (RFC: retention) and the world opens offline. `by`/`ts` are the FIRST
 *   publish (no seq: a snapshot's re-synthesized entries carry their own); a re-publish with reworded prose (`note`, outside the
 *   hash) takes the new record. Absent until the first publish, so states
 *   and snapshots from before the verb keep their shape.
 */

/** The rights ladder (PROTOCOL.md §7): none < spectator < visitor < builder
 *  < owner. The two rungs below visitor are ENTRY: `none` may not come in at
 *  all (the world is invisible to them), `spectator` may watch but has no
 *  body. Ranks of the original three are unchanged, so every verb gate that
 *  compares against 0/1/2 means what it always meant.
 *  @type {Record<string, number>} */
const ROLE_RANK = { none: -2, spectator: -1, visitor: 0, builder: 1, owner: 2 };

function placerOf(a) {
  const p = a?.placer;
  if (!p || typeof p !== "object" || typeof p.id !== "string" || !p.id) return undefined;
  return { id: p.id, ...(typeof p.sub === "string" && p.sub ? { sub: p.sub } : {}) };
}

import { trimRecentChat } from "./frozen/chatwindow.js";

/** @returns {WorldState} */
export const emptyState = () => ({
  entities: {}, terrain: null, grass: null, sky: null, assets: [], recentChat: [], chatTotal: 0,
  roles: {}, bans: {},
});

/** Fold one entry into the running state. This is the ONLY place that knows how
 *  a verb changes the world's shape, and it must stay a pure function of the
 *  log — if it ever disagrees with what a client renders, joiners see a world
 *  that never existed.
 *  @param {WorldState} st @param {LogEntry} e */
export function foldEntry(st, e) {
  const a = /** @type {any} */ (e.args);
  switch (e.verb) {
    case "force":
      return;
    case "punt":
      return;
    case "spawn": {
      if (!a?.id || (a.lib != null && !a.lib)) return;
      const prev = st.entities[a.id];
      st.entities[a.id] = {
        ...(a.lib != null ? { lib: a.lib } : {}), pos: a.pos ?? [0, 0, 0], ...orient(a),
        ...(a.scale != null ? { scale: a.scale } : {}),
        ...(Array.isArray(a.scale3) && a.scale3.length === 3 && a.scale3.every(Number.isFinite) ? { scale3: a.scale3 } : {}),
        ...(a.collide != null ? { collide: a.collide } : {}),
        ...(placerOf(a) ? { placer: placerOf(a) } : {}),
        actor: e.actor, ts: e.ts, born: bornOf(prev, "spawn", a, e),
      };
      return;
    }
    case "place": {
      const ent = st.entities[a?.id];
      if (!ent) return;
      if (Array.isArray(a.pos) && a.pos.length === 3 && a.pos.every(Number.isFinite)) ent.pos = a.pos;
      reorient(ent, a);
      if (a.scale != null) ent.scale = a.scale;
      if (Array.isArray(a.scale3) && a.scale3.length === 3 && a.scale3.every(Number.isFinite)) ent.scale3 = a.scale3; else if (a.scale != null) delete ent.scale3;
      return;
    }
    case "light": {
      if (!a?.id) return;
      const prev = st.entities[a.id];
      const base = prev?.kind === "light" ? prev : null;
      const keep = a.keep ?? base?.keep;
      const day = a.day ?? base?.day;
      st.entities[a.id] = {
        kind: "light", pos: a.pos ?? base?.pos ?? [0, 1, 0],
        color: a.color ?? base?.color ?? 0xffd9a0,
        intensity: a.intensity ?? base?.intensity ?? 16,
        range: a.range ?? base?.range ?? 10,
        ...(keep ? { keep: true } : {}),
        ...(day === false ? { day: false } : {}),
        ...(base?.comp ? { comp: base.comp } : {}),
        ...(base?.parent ? { parent: base.parent } : {}),
        ...(base?.yaw != null ? { yaw: base.yaw } : {}),
        ...(base?.q ? { q: base.q } : {}),
        ...(base?.scale != null ? { scale: base.scale } : {}),
        ...(base?.scale3 ? { scale3: base.scale3 } : {}),
        ...((base?.placer ?? placerOf(a)) ? { placer: base?.placer ?? placerOf(a) } : {}),
        actor: e.actor, ts: e.ts, born: bornOf(prev, "light", a, e),
      };
      return;
    }
    case "caption": {
      const n = normalizeCaptionArgs(a);
      if (!n.ok) return;
      const args = { ...n.args, gen: Number(a.gen) || 0 };
      const ent = st.entities[args.id];
      if (!ent || captionRefusal(ent.comp?.captions, args)) return;
      const bag = foldCaption(ent.comp?.captions, args);
      ent.comp ??= {};
      if (bag) ent.comp.captions = bag; else delete ent.comp.captions;
      if (!Object.keys(ent.comp).length) delete ent.comp;
      return;
    }
    case "remove": {
      const gone = st.entities[a?.id];
      if (gone) {
        for (const child of Object.values(st.entities)) {
          if (child.parent?.to !== a.id) continue;
          const off = child.parent.offset ?? [0, 0, 0];
          if (gone.q || child.parent.q) {
            const qg = gone.q ?? qFromYaw(gone.yaw ?? 0);
            const r = qRotate(qg, [Number(off[0]) || 0, Number(off[1]) || 0, Number(off[2]) || 0]);
            child.pos = [gone.pos[0] + r[0], gone.pos[1] + r[1], gone.pos[2] + r[2]];
            setQ(child, qMul(qg, child.parent.q ?? qFromYaw(child.parent.yaw ?? 0)));
            delete child.parent;
            continue;
          }
          const yaw = gone.yaw ?? 0;
          const [ox, oy, oz] = off;
          child.pos = [
            gone.pos[0] + ox * Math.cos(yaw) + oz * Math.sin(yaw),
            gone.pos[1] + oy,
            gone.pos[2] - ox * Math.sin(yaw) + oz * Math.cos(yaw),
          ];
          child.yaw = yaw + (child.parent.yaw ?? 0);
          delete child.parent;
        }
        if (st.mounts) {
          for (const [id, rel] of Object.entries(st.mounts)) if (rel.to === a.id) delete st.mounts[id];
          if (!Object.keys(st.mounts).length) delete st.mounts;
        }
      }
      delete st.entities[a?.id];
      return;
    }
    case "epoch": {
      // Dialect 3 (PROTOCOL_v2 §3): the world enters — or upgrades — its
      // deterministic-sim epoch. The instant fold records WHICH epoch is
      // active (joiners and validators need it); the sim fold (shared/
      // sim.js, run beside this one) owns everything the epoch means.
      // Leaving (PROTOCOL_v2 §3, ruling 2026-09-01): an explicit `sim: null`
      // ends the epoch — joiners and validators see none. Additive: no log
      // written before this rule carries such an entry (the sequencer
      // refused it), so every old fold is byte-identical. A MISSING sim is
      // still no entry at all.
      if (a && a.sim === null) { st.epoch = null; return; }
      if (typeof a?.sim !== "string" || !Number.isInteger(a?.tickMs)) return;
      st.epoch = { sim: a.sim, tickMs: a.tickMs, ts: e.ts, seq: e.seq };
      return;
    }
    case "terrain": st.terrain = a; return;
    case "grass": st.grass = a?.clear ? null : a; return;
    case "sky": st.sky = foldSkyEntry(null, { verb: "sky", args: a, ts: e.ts, seq: e.seq, actor: e.actor }); return;
    case "weather": st.sky = foldSkyEntry(st.sky, { verb: "weather", args: a, ts: e.ts, seq: e.seq, actor: e.actor }); return;
    case "asset":
      if (a?.path && !st.assets.some((x) => x.path === a.path)) {
        st.assets.push({ name: a.name ?? "upload", path: a.path });
      }
      return;
    case "blueprint": {
      const rec = a?.record;
      if (!rec || typeof rec !== "object" || Array.isArray(rec) || typeof a.hash !== "string") return;
      let h;
      try { h = blueprintHash(rec); } catch { return; }
      if (h !== a.hash) return;
      st.blueprints ??= {};
      const held = st.blueprints[h];
      st.blueprints[h] = held ? { ...held, record: rec } : { record: rec, by: e.actor, ts: e.ts };
      return;
    }
    case "say":
      st.recentChat.push({ actor: e.actor, text: String(a?.text ?? ""), ts: e.ts, seq: e.seq });
      st.chatTotal = (st.chatTotal ?? 0) + 1;
      trimRecentChat(st.recentChat);
      return;
    case "grant": {
      if (!a?.id) return;
      st.roles ??= {};
      if (a.revoke === true) {
        const gone = st.roles[a.id];
        if (!(a.sub && gone?.sub && gone.sub !== a.sub)) delete st.roles[a.id];
        if (a.sub) for (const k of Object.keys(st.roles)) if (st.roles[k]?.sub === a.sub) delete st.roles[k];
        return;
      }
      const occupant = st.roles[a.id];
      if (a.sub && occupant?.sub && occupant.sub !== a.sub) return;
      const stale = a.sub ? Object.keys(st.roles).filter((k) => k !== a.id && st.roles[k]?.sub === a.sub) : [];
      const cur = occupant ?? (stale.length === 1 ? st.roles[stale[0]] : undefined) ?? { role: "builder" };
      for (const k of stale) delete st.roles[k];
      const role = ROLE_RANK[a.role] != null ? a.role : cur.role;
      const gen = a.gen != null ? Boolean(a.gen) : cur.gen;
      const fly = a.fly != null ? Boolean(a.fly) : cur.fly;
      const caption = a.caption === null ? undefined
        : (a.caption && typeof a.caption === "object" && a.caption.id
          ? { id: String(a.caption.id), ...(a.caption.born != null ? { born: a.caption.born } : {}) }
          : cur.caption);
      const until = role === "owner" || a.id === "*" ? undefined
        : a.until === null ? undefined
          : (typeof a.until === "number" && Number.isFinite(a.until) ? a.until : cur.until);
      st.roles[a.id] = { role, ...(gen ? { gen: true } : {}), ...(fly ? { fly: true } : {}), ...(caption ? { caption } : {}),
        ...(a.sub ? { sub: String(a.sub) } : cur.sub ? { sub: cur.sub } : {}),
        ...(until != null ? { until } : {}) };
      return;
    }
    case "ban": {
      if (!a?.id) return;
      st.bans ??= {};
      st.bans[String(a.id).toLowerCase()] = {
        by: e.actor, ts: e.ts,
        ...(a.reason ? { reason: String(a.reason) } : {}),
        ...(a.sub ? { sub: String(a.sub) } : {}),
      };
      return;
    }
    case "unban": {
      if (!a?.id || !st.bans) return;
      const key = String(a.id).toLowerCase();
      delete st.bans[key];
      for (const [k, b] of Object.entries(st.bans)) if (b.sub === a.id) delete st.bans[k];
      return;
    }
    case "comp": {
      const ent = st.entities[a?.id];
      if (!ent || typeof a?.type !== "string") return;
      if (a.type === "captions") return;
      ent.comp ??= {};
      if (a.data == null) delete ent.comp[a.type]; else ent.comp[a.type] = a.data;
      if (!Object.keys(ent.comp).length) delete ent.comp;
      return;
    }
    case "motion": {
      const ent = st.entities[a?.id];
      if (!ent) return;
      const { id: _id, ...m } = a;
      if (m.type != null && m.t0 == null) m.t0 = e.ts;
      ent.comp ??= {};
      if (m.type == null) delete ent.comp.motion; else ent.comp.motion = m;
      if (!Object.keys(ent.comp).length) delete ent.comp;
      return;
    }
    case "mount": {
      if (!a?.id || !a?.to || a.id === a.to) return;
      const rel = {
        to: String(a.to),
        ...(a.slot ? { slot: String(a.slot) } : {}),
        ...(Array.isArray(a.offset) ? { offset: a.offset } : {}),
        ...(a.yaw != null ? { yaw: a.yaw } : {}),
        ...(qNorm(a.q) ? { q: qNorm(a.q) } : {}),
      };
      const ent = st.entities[a.id];
      if (ent) ent.parent = rel;
      else { st.mounts ??= {}; st.mounts[a.id] = rel; }
      return;
    }
    case "dismount": {
      if (!a?.id) return;
      const ent = st.entities[a.id];
      if (ent) {
        delete ent.parent;
        if (Array.isArray(a.pos) && a.pos.length === 3 && a.pos.every(Number.isFinite)) ent.pos = a.pos;
        reorient(ent, a);
      }
      if (st.mounts) {
        delete st.mounts[a.id];
        if (!Object.keys(st.mounts).length) delete st.mounts;
      }
      return;
    }
    case "behavior": {
      if (!a?.id) return;
      st.behaviors ??= {};
      if (a.remove) {
        delete st.behaviors[a.id];
        if (!Object.keys(st.behaviors).length) delete st.behaviors;
        return;
      }
      if (typeof a.src !== "string") return;
      st.behaviors[a.id] = {
        src: a.src,
        ...(a.runtime === "client" ? { runtime: "client" } : {}),
        ...(a.attach ? { attach: String(a.attach) } : {}),
        ...(a.caps ? { caps: a.caps } : {}),
        ...(a.knobs ? { knobs: a.knobs } : {}),
        author: String(a.by ?? e.actor),
        ...(typeof a.bySub === "string" && a.bySub ? { authorSub: a.bySub } : {}),
        ts: e.ts,
      };
      return;
    }
    case "bstate": {
      const rec = st.behaviors?.[a?.id];
      if (rec && a.data && typeof a.data === "object") rec.state = a.data;
      return;
    }
    default: return;
  }
}
