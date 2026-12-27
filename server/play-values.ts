// server/play-values.ts — server-side play-overlay persistence (<worldDir>/play.json and players/<actorId>.json).
// Atomic 0600 writes via writePrivate; never silently overwrites corrupt files; never clears dirty flag on failed write.
import fs from "node:fs";
import path from "node:path";
import { writePrivate } from "./fs-util.ts";
import { mkdirDurable } from "./durable.ts";
import { createPlayStore, parsePlayAddr } from "../shared/play.js";
import { readVarDef, validateVarValue } from "../shared/vars.js";
import { isIdentity } from "../shared/protocol/fold.js";

type StoredEntry = {
  value: unknown;
  seenBy: string;
  by: string | null;
  ts: number;
};

type PlayFile = {
  v: 1;
  actor?: string;
  values: Record<string, StoredEntry>;
};

export class PlayValues {
  readonly dir: string;
  readonly worldFile: string;
  readonly playersDir: string;
  readonly store = createPlayStore();

  private worldDirty = false;
  private dirtyActors = new Set<string>();
  private loadedActors = new Set<string>();
  private wedgedFiles = new Set<string>();

  constructor(worldDir: string) {
    this.dir = worldDir;
    this.worldFile = path.join(worldDir, "play.json");
    this.playersDir = path.join(worldDir, "players");
  }

  hasActor(actorId: string): boolean {
    return this.loadedActors.has(actorId);
  }

  private playerFile(actorId: string): string {
    if (!isIdentity(actorId)) throw new Error(`invalid player id for play file: ${actorId}`);
    return path.join(this.playersDir, `${actorId}.json`);
  }

  /** Load <worldDir>/play.json and any existing <worldDir>/players/*.json into the store, validating against `st`. */
  loadWorld(st: any) {
    this.loadFile(this.worldFile, null, st);
    let files: string[] = [];
    try {
      files = fs.readdirSync(this.playersDir);
    } catch (e: any) {
      if (e?.code !== "ENOENT") {
        console.warn(`[play-values] could not read ${this.playersDir}: ${e?.message ?? e}`);
      }
      return;
    }
    for (const f of files) {
      if (!f.endsWith(".json")) continue;
      const actorId = f.slice(0, -5);
      if (!isIdentity(actorId)) continue;
      this.loadActor(actorId, st);
    }
  }

  /** Load a single player's persisted values if not already loaded. */
  loadActor(actorId: string, st: any) {
    if (this.loadedActors.has(actorId)) return;
    const file = this.playerFile(actorId);
    this.loadFile(file, actorId, st);
    this.loadedActors.add(actorId);
  }

  private loadFile(filePath: string, scopeActor: string | null, st: any) {
    let raw: string;
    try {
      raw = fs.readFileSync(filePath, "utf8");
    } catch (e: any) {
      if (e?.code === "ENOENT") return;
      // Never treat an unreadable file as empty and later overwrite it.
      this.wedgedFiles.add(filePath);
      console.error(`[play-values] unreadable file ${filePath} (will not overwrite): ${e?.message ?? e}`);
      return;
    }
    let parsed: any;
    try {
      parsed = JSON.parse(raw);
    } catch (e: any) {
      this.wedgedFiles.add(filePath);
      console.error(`[play-values] corrupt JSON in ${filePath} (will not overwrite): ${e?.message ?? e}`);
      return;
    }
    if (!parsed || typeof parsed !== "object" || parsed.v !== 1 || !parsed.values || typeof parsed.values !== "object" || Array.isArray(parsed.values)) {
      this.wedgedFiles.add(filePath);
      console.error(`[play-values] unexpected format in ${filePath} (will not overwrite)`);
      return;
    }
    for (const [addr, rec] of Object.entries<any>(parsed.values)) {
      const p = parsePlayAddr(addr);
      if (!p || !rec || typeof rec !== "object") continue;
      const { id: entId, comp: compKey, field } = p;
      const defRaw = st?.entities?.[entId]?.c?.[compKey];
      if (compKey.startsWith("var:")) {
        const def = readVarDef(defRaw);
        if (!def || def.keep !== "world") continue;
        if ((def.per === "person") !== (scopeActor !== null)) continue;
        if (validateVarValue(def, rec.value, st) !== null) continue;
        this.store.set(addr, rec.value, {
          actor: scopeActor,
          keep: "world",
          seenBy: def.seenBy,
          by: typeof rec.by === "string" ? rec.by : null,
          ts: Number.isFinite(rec.ts) ? Math.floor(rec.ts) : 0,
          silent: true,
        });
      } else if (scopeActor === null && compKey.startsWith("leaderboard:") && field === "entries" && defRaw && typeof defRaw === "object" && Array.isArray(rec.value)) {
        this.store.set(addr, rec.value, {
          actor: null,
          keep: "world",
          seenBy: "everyone",
          by: typeof rec.by === "string" ? rec.by : null,
          ts: Number.isFinite(rec.ts) ? Math.floor(rec.ts) : 0,
          silent: true,
        });
      } else if (scopeActor === null && defRaw && typeof defRaw === "object" && defRaw.keep === "world") {
        if (
          (compKey.startsWith("state-machine:") && field === "state" && rec.value && typeof rec.value === "object" && typeof rec.value.state === "string" && Object.hasOwn(defRaw.states ?? {}, rec.value.state)) ||
          (compKey.startsWith("timeline:") && field === "clock" && rec.value && typeof rec.value === "object" && Number.isFinite(rec.value.durationMs)) ||
          (compKey.startsWith("timer:") && field === "clock" && rec.value && typeof rec.value === "object" && Number.isFinite(rec.value.durationMs))
        ) {
          this.store.set(addr, rec.value, {
            actor: null,
            keep: "world",
            seenBy: "everyone",
            by: typeof rec.by === "string" ? rec.by : null,
            ts: Number.isFinite(rec.ts) ? Math.floor(rec.ts) : 0,
            silent: true,
          });
        }
      }
    }
  }

  /** Mark world or per-person persisted state dirty after a keep:"world" write or clear. */
  markDirty(keep: string, actor: string | null) {
    if (keep !== "world") return;
    if (actor) {
      this.dirtyActors.add(actor);
    } else {
      this.worldDirty = true;
    }
  }

  /** Persist all dirty keep:"world" entries atomically (0600). Keeps dirty flag if a write fails. */
  flush(st?: any) {
    if (this.worldDirty) {
      if (this.writeScope(this.worldFile, null)) {
        this.worldDirty = false;
      }
    }
    for (const actorId of [...this.dirtyActors]) {
      if (!this.loadedActors.has(actorId) && st) {
        this.loadActor(actorId, st);
      }
      if (this.writeScope(this.playerFile(actorId), actorId)) {
        this.dirtyActors.delete(actorId);
      }
    }
  }

  private writeScope(filePath: string, scopeActor: string | null): boolean {
    if (this.wedgedFiles.has(filePath)) {
      console.error(`[play-values] refusing to overwrite wedged file ${filePath}`);
      return false;
    }
    const values: Record<string, StoredEntry> = {};
    for (const entry of this.store.allEntries()) {
      if (entry.keep !== "world") continue;
      if (entry.actor !== scopeActor) continue;
      values[entry.addr] = {
        value: entry.value,
        seenBy: entry.seenBy,
        by: entry.by,
        ts: entry.ts,
      };
    }
    const payload: PlayFile = {
      v: 1,
      ...(scopeActor ? { actor: scopeActor } : {}),
      values,
    };
    try {
      mkdirDurable(path.dirname(filePath));
      writePrivate(filePath, JSON.stringify(payload, null, 2) + "\n");
      return true;
    } catch (e: any) {
      console.error(`[play-values] failed to write ${filePath}: ${e?.message ?? e}`);
      return false;
    }
  }
}
