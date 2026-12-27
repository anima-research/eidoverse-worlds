// server/play-values.ts — Persistence-backed Play Overlay (`w.play`) for a world.
// Wraps shared/protocol/play.js with atomic 0600 persistence to <worldDir>/play.json
// and <worldDir>/players/<actorId>.json, join/drain WS streaming, and forgetActor().

import fs from "node:fs";
import path from "node:path";
import { replaceDurable, syncDir } from "./durable.ts";
import {
  createPlayStore,
  mayRead,
  parsePlayAddress,
  PLAY_CAPS,
} from "../shared/protocol/play.js";
import { jcs, utf8Len } from "../shared/protocol/fold.js";

export const JOIN_CHUNK_MAX_BYTES = 256 * 1024;
export const FLUSH_INTERVAL_MS = 10_000;

export type PlayViewer = {
  actorId: string | null;
  role: string | null;
  team?: string | null;
  tags?: Set<string> | string[] | null;
};

export type PlayWireMessage = {
  type: "play";
  values: (readonly [string, unknown] | readonly [string, unknown, string])[];
  at: number;
  full?: boolean;
  more?: boolean;
};

type PersistedEntry = {
  value: unknown;
  seenBy?: unknown;
  schemaSig?: string;
};

type PersistedFile = {
  v: 1;
  entries: Record<string, PersistedEntry>;
};

const safeActorFile = (actorId: string) => `${actorId.replace(/[^a-zA-Z0-9_-]/g, "_")}.json`;

export class PlayValues {
  readonly dir: string;
  readonly worldFile: string;
  readonly playersDir: string;
  readonly store: ReturnType<typeof createPlayStore>;

  private worldDirty = false;
  private dirtyActors = new Set<string>();
  private loadedActors = new Set<string>();
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  constructor(worldDir: string, { autoFlush = false, flushMs = FLUSH_INTERVAL_MS } = {}) {
    this.dir = worldDir;
    this.worldFile = path.join(worldDir, "play.json");
    this.playersDir = path.join(worldDir, "players");
    this.store = createPlayStore();

    this.store.onChange((item: any) => {
      const entry = item?.entry;
      if (!entry || entry.keep !== "world") return;
      if (entry.per === "person" && entry.actorId) {
        this.dirtyActors.add(entry.actorId);
      } else if (entry.per === "world") {
        this.worldDirty = true;
      }
    });

    this.loadWorld();

    if (autoFlush && flushMs > 0) {
      this.flushTimer = setInterval(() => {
        if (!this.closed) this.flush();
      }, flushMs);
      this.flushTimer.unref?.();
    }
  }

  /** Load persisted `keep: "world"`, `per: "world"` entries from `<worldDir>/play.json`.
   *  `keep: "live"` entries (such as live clocks) are never restored.
   *  Entries with a mismatched `schemaSig` (when `expectedSig` returns a non-null string) are discarded. */
  loadWorld(expectedSig?: (address: string) => string | null): number {
    if (!fs.existsSync(this.worldFile)) return 0;
    let data: PersistedFile | null = null;
    try {
      data = JSON.parse(fs.readFileSync(this.worldFile, "utf8"));
    } catch {
      return 0;
    }
    if (!data || typeof data !== "object" || !data.entries || typeof data.entries !== "object") return 0;
    let loaded = 0;
    let discarded = false;
    for (const [address, rec] of Object.entries(data.entries)) {
      const parsed = parsePlayAddress(address);
      if (!parsed || !rec || typeof rec !== "object") continue;
      // Defensive: never restore a keep: "live" entry even if manually present
      if ((rec as any).keep === "live") { discarded = true; continue; }
      if (expectedSig) {
        const want = expectedSig(address);
        if (want && rec.schemaSig !== want) {
          discarded = true;
          continue;
        }
      }
      const r = this.store.set(address, rec.value, {
        per: "world",
        keep: "world",
        seenBy: rec.seenBy ?? "everyone",
        ...(rec.schemaSig ? { schemaSig: rec.schemaSig } : {}),
        silent: true,
      });
      if (r.ok && !r.pruned) loaded++;
    }
    this.worldDirty = discarded;
    return loaded;
  }

  /** Lazy-load `<worldDir>/players/<actorId>.json` when `actorId` joins.
   *  Entries with a mismatched `schemaSig` (when `expectedSig` returns a non-null string) are discarded. */
  loadActor(actorId: string, expectedSig?: (address: string) => string | null): number {
    if (!actorId || this.loadedActors.has(actorId)) return 0;
    this.loadedActors.add(actorId);
    const file = path.join(this.playersDir, safeActorFile(actorId));
    if (!fs.existsSync(file)) return 0;
    let data: PersistedFile | null = null;
    try {
      data = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return 0;
    }
    if (!data || typeof data !== "object" || !data.entries || typeof data.entries !== "object") return 0;
    let loaded = 0;
    let discarded = false;
    for (const [address, rec] of Object.entries(data.entries)) {
      const parsed = parsePlayAddress(address);
      if (!parsed || !rec || typeof rec !== "object") continue;
      if ((rec as any).keep === "live") { discarded = true; continue; }
      if (expectedSig) {
        const want = expectedSig(address);
        if (want && rec.schemaSig !== want) {
          discarded = true;
          continue;
        }
      }
      const r = this.store.set(address, rec.value, {
        per: "person",
        actorId,
        keep: "world",
        seenBy: rec.seenBy ?? "everyone",
        ...(rec.schemaSig ? { schemaSig: rec.schemaSig } : {}),
        silent: true,
      });
      if (r.ok && !r.pruned) loaded++;
    }
    if (discarded) this.dirtyActors.add(actorId);
    return loaded;
  }

  /** Atomically flush dirty `keep: "world"` entries to disk with mode `0600`. */
  flush(): { worldWritten: boolean; playersWritten: number } {
    let worldWritten = false;
    let playersWritten = 0;

    if (this.worldDirty) {
      const entries: Record<string, PersistedEntry> = {};
      for (const e of this.store.entriesWorld()) {
        if (e.keep !== "world") continue;
        entries[e.address] = {
          value: e.value,
          ...(e.seenBy !== "everyone" ? { seenBy: e.seenBy } : {}),
          ...(e.schemaSig ? { schemaSig: e.schemaSig } : {}),
        };
      }
      if (Object.keys(entries).length === 0) {
        if (fs.existsSync(this.worldFile)) {
          fs.unlinkSync(this.worldFile);
          syncDir(this.dir);
        }
      } else {
        replaceDurable(this.worldFile, JSON.stringify({ v: 1, entries }, null, 0), 0o600);
      }
      this.worldDirty = false;
      worldWritten = true;
    }

    if (this.dirtyActors.size > 0) {
      for (const actorId of [...this.dirtyActors]) {
        this.dirtyActors.delete(actorId);
        const file = path.join(this.playersDir, safeActorFile(actorId));
        const entries: Record<string, PersistedEntry> = {};
        for (const e of this.store.entriesForActor(actorId)) {
          if (e.keep !== "world") continue;
          entries[e.address] = {
            value: e.value,
            ...(e.seenBy !== "everyone" ? { seenBy: e.seenBy } : {}),
            ...(e.schemaSig ? { schemaSig: e.schemaSig } : {}),
          };
        }
        if (Object.keys(entries).length === 0) {
          if (fs.existsSync(file)) {
            fs.unlinkSync(file);
            if (fs.existsSync(this.playersDir)) syncDir(this.playersDir);
          }
        } else {
          replaceDurable(file, JSON.stringify({ v: 1, entries }, null, 0), 0o600);
        }
        playersWritten++;
      }
    }

    return { worldWritten, playersWritten };
  }

  /** Purge all RAM entries for `actorId` FIRST, then unlink/rewrite disk files. */
  forgetActor(actorId: string): { ramRemoved: number; fileRemoved: boolean } {
    // Step 1: purge RAM before touching disk
    const ramRemoved = this.store.forgetActor(actorId);
    this.dirtyActors.delete(actorId);
    this.loadedActors.delete(actorId);

    // Step 2: unlink per-person file on disk
    const file = path.join(this.playersDir, safeActorFile(actorId));
    let fileRemoved = false;
    if (fs.existsSync(file)) {
      fs.unlinkSync(file);
      if (fs.existsSync(this.playersDir)) syncDir(this.playersDir);
      fileRemoved = true;
    }

    // Step 3: if any world-level entry changed, rewrite play.json immediately
    if (this.worldDirty) {
      this.flush();
    }

    return { ramRemoved, fileRemoved };
  }

  /** Record disconnect for 120 s grace window before sweeping `per: "person"` `keep: "live"` entries. */
  markDisconnected(actorId: string, now: number = Date.now()) {
    this.store.markDisconnected(actorId, now);
  }

  /** Cancel pending disconnect grace on reconnect. */
  markConnected(actorId: string) {
    this.store.markConnected(actorId);
  }

  /** Sweep `per: "person"` `keep: "live"` entries for actors disconnected >= `graceMs` (default 120 s). */
  sweepDisconnected(now: number = Date.now(), graceMs: number = 120_000) {
    return this.store.sweepDisconnected(now, graceMs);
  }

  /** Build `mayRead`-filtered join frames (`<= 256 KiB` each, `full: true` on the first frame, `more: true` on non-final frames)
   *  covering `per: "world"` entries and `per: "person"` entries for `presentActorIds`. */
  joinMessagesFor(
    viewer: PlayViewer,
    presentActorIds: Iterable<string> = [],
    now: number = Date.now(),
  ): PlayWireMessage[] {
    const tuples: (readonly [string, unknown] | readonly [string, unknown, string])[] = [];

    for (const e of this.store.entriesWorld()) {
      if (!mayRead(e, viewer.actorId, viewer.role, viewer.team ?? null, viewer.tags ?? null)) continue;
      tuples.push([e.address, e.value]);
    }

    const seenActors = new Set<string>();
    for (const actorId of presentActorIds) {
      if (!actorId || seenActors.has(actorId)) continue;
      seenActors.add(actorId);
      for (const e of this.store.entriesForActor(actorId)) {
        if (!mayRead(e, viewer.actorId, viewer.role, viewer.team ?? null, viewer.tags ?? null)) continue;
        tuples.push([e.address, e.value, actorId]);
      }
    }

    if (tuples.length === 0) {
      return [{ type: "play", full: true, values: [], at: now }];
    }

    const frames: PlayWireMessage[] = [];
    let batch: (readonly [string, unknown] | readonly [string, unknown, string])[] = [];
    let batchBytes = 64;

    for (const t of tuples) {
      const tb = utf8Len(jcs(t)) + 2;
      if (batch.length > 0 && batchBytes + tb > JOIN_CHUNK_MAX_BYTES) {
        frames.push({ type: "play", ...(frames.length === 0 ? { full: true } : {}), values: batch, at: now, more: true });
        batch = [];
        batchBytes = 64;
      }
      batch.push(t);
      batchBytes += tb;
    }
    if (batch.length > 0) {
      frames.push({ type: "play", ...(frames.length === 0 ? { full: true } : {}), values: batch, at: now });
    }
    return frames;
  }

  /** Drain up to `limit` dirty tuples (two priority lanes) and build per-viewer `mayRead`-filtered messages. */
  drainMessagesFor<V extends PlayViewer>(
    viewers: Iterable<V>,
    limit: number = PLAY_CAPS.DRAIN_DEFAULT_LIMIT,
    now: number = Date.now(),
  ): { messages: Map<V, PlayWireMessage>; more: boolean; drained: number } {
    const { items, more } = this.store.drainDirty(limit, { withMeta: true }) as any;
    const messages = new Map<V, PlayWireMessage>();
    if (!items || items.length === 0) return { messages, more, drained: 0 };

    for (const v of viewers) {
      const values: (readonly [string, unknown] | readonly [string, unknown, string])[] = [];
      for (const item of items) {
        if (!mayRead(item.entry, v.actorId, v.role, v.team ?? null, v.tags ?? null)) continue;
        values.push(
          item.per === "person"
            ? [item.address, item.value, item.actorId]
            : [item.address, item.value],
        );
      }
      if (values.length > 0) {
        messages.set(v, { type: "play", values, at: now, ...(more ? { more: true } : {}) });
      }
    }
    return { messages, more, drained: items.length };
  }

  /** Clean shutdown: stop periodic timer and flush any dirty `keep: "world"` state. */
  close() {
    this.closed = true;
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    this.flush();
  }
}

export function createPlayValues(worldDir: string, opts?: { autoFlush?: boolean; flushMs?: number }) {
  return new PlayValues(worldDir, opts);
}
