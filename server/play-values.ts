// server/play-values.ts — server-side play-overlay persistence (<worldDir>/play.json and players/<actorId>.json).
// Batched 1s writes + clean-shutdown flush; atomic 0600 writes via writePrivate; never silently overwrites corrupt files.
import fs from "node:fs";
import path from "node:path";
import { writePrivate } from "./fs-util.ts";
import { mkdirDurable } from "./durable.ts";
import { createPlayStore, parsePlayAddr } from "../shared/play.js";
import { readVarDef, validateVarValue } from "../shared/vars.js";
import { isIdentity } from "../shared/protocol/fold.js";

/** What is kept says neither who changed it last nor when. A person is named only where the value is theirs (a file of their own). */
type StoredEntry = {
  value: unknown;
};

type PlayFile = {
  v: 1;
  actor?: string;
  values: Record<string, StoredEntry>;
};

const FLUSH_INTERVAL_MS = 1000;

export class PlayValues {
  readonly dir: string;
  readonly worldFile: string;
  readonly playersDir: string;
  readonly store = createPlayStore();

  private worldDirty = false;
  private dirtyActors = new Set<string>();
  private wedgedFiles = new Set<string>();
  private loggedWedged = new Set<string>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(worldDir: string) {
    this.dir = worldDir;
    this.worldFile = path.join(worldDir, "play.json");
    this.playersDir = path.join(worldDir, "players");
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
      this.loadFile(this.playerFile(actorId), actorId, st);
    }
  }

  private loadFile(filePath: string, scopeActor: string | null, st: any) {
    let raw: string;
    try {
      raw = fs.readFileSync(filePath, "utf8");
    } catch (e: any) {
      if (e?.code === "ENOENT") return;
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
      const { id: entId, comp: compKey } = p;
      if (!compKey.startsWith("var:")) continue;
      const def = readVarDef(st?.entities?.[entId]?.c?.[compKey]);
      if (!def || def.keep !== "world") continue;
      if ((def.per === "person") !== (scopeActor !== null)) continue;
      if (validateVarValue(def, rec.value, st) !== null) continue;
      this.store.set(addr, rec.value, {
        actor: scopeActor,
        keep: "world",
        seenBy: def.seenBy,
        silent: true,
      });
    }
  }

  /** Mark world or per-person persisted state dirty after a keep:"world" write or clear, scheduling a batched flush. */
  markDirty(keep: string, actor: string | null) {
    if (keep !== "world") return;
    if (actor) {
      this.dirtyActors.add(actor);
    } else {
      this.worldDirty = true;
    }
    this.scheduleFlush();
  }

  private scheduleFlush() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, FLUSH_INTERVAL_MS);
    this.flushTimer.unref?.();
  }

  /** Persist all dirty keep:"world" entries atomically (0600). Keeps dirty flag if a write fails. */
  flush() {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.worldDirty) {
      if (this.writeScope(this.worldFile, null)) {
        this.worldDirty = false;
      }
    }
    for (const actorId of [...this.dirtyActors]) {
      if (this.writeScope(this.playerFile(actorId), actorId)) {
        this.dirtyActors.delete(actorId);
      }
    }
  }

  private writeScope(filePath: string, scopeActor: string | null): boolean {
    if (this.wedgedFiles.has(filePath)) {
      if (!this.loggedWedged.has(filePath)) {
        this.loggedWedged.add(filePath);
        console.error(`[play-values] refusing to overwrite wedged file ${filePath}`);
      }
      return false;
    }
    const values: Record<string, StoredEntry> = {};
    for (const entry of this.store.entriesForActor(scopeActor)) {
      if (entry.keep !== "world") continue;
      values[entry.addr] = { value: entry.value };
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
