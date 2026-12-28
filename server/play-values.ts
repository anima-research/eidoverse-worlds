// server/play-values.ts — server-side play-overlay persistence (<worldDir>/play.json and players/<actorId>.json).
// Async 1s batched writes (capped concurrency, per-file in-flight guard) + synchronous clean-shutdown flush;
// atomic 0600 writes; never silently overwrites corrupt files; stops timer on retire/close.
import fs from "node:fs";
import fsp from "node:fs/promises";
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
const ASYNC_BATCH_CONCURRENCY = 4;

async function writePrivateAsync(filePath: string, data: string): Promise<void> {
  const dir = path.dirname(filePath);
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
  const fh = await fsp.open(tmp, "w", 0o600);
  try {
    await fh.writeFile(data, "utf8");
    await fh.sync();
  } catch (e) {
    try { await fh.close(); } catch { }
    try { await fsp.unlink(tmp); } catch { }
    throw e;
  }
  await fh.close();
  if (process.platform !== "win32") {
    try { await fsp.chmod(tmp, 0o600); } catch { }
  }
  await fsp.rename(tmp, filePath);
}

export class PlayValues {
  readonly dir: string;
  readonly worldFile: string;
  readonly playersDir: string;
  readonly store = createPlayStore();

  private worldDirty = false;
  private dirtyActors = new Set<string>();
  private wedgedFiles = new Set<string>();
  private loggedWedged = new Set<string>();
  private inFlight = new Set<string>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  constructor(worldDir: string) {
    this.dir = worldDir;
    this.worldFile = path.join(worldDir, "play.json");
    this.playersDir = path.join(worldDir, "players");
  }

  /** Stop the background flush timer and prevent future async writes (e.g. when a world is retired). */
  close() {
    this.closed = true;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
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

  /** Mark world or per-person persisted state dirty after a keep:"world" write or clear, scheduling a batched async flush. */
  markDirty(keep: string, actor: string | null) {
    if (keep !== "world" || this.closed) return;
    if (actor) {
      this.dirtyActors.add(actor);
    } else {
      this.worldDirty = true;
    }
    this.scheduleFlush();
  }

  private hasRetryableDirty(): boolean {
    if (this.worldDirty && !this.wedgedFiles.has(this.worldFile)) return true;
    for (const a of this.dirtyActors) {
      if (!this.wedgedFiles.has(this.playerFile(a))) return true;
    }
    return false;
  }

  private scheduleFlush() {
    if (this.closed || this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flushAsync();
    }, FLUSH_INTERVAL_MS);
    this.flushTimer.unref?.();
  }

  private buildPayload(scopeActor: string | null): string {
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
    return JSON.stringify(payload, null, 2) + "\n";
  }

  private isWedged(filePath: string): boolean {
    if (!this.wedgedFiles.has(filePath)) return false;
    if (!this.loggedWedged.has(filePath)) {
      this.loggedWedged.add(filePath);
      console.error(`[play-values] refusing to overwrite wedged file ${filePath}`);
    }
    return true;
  }

  /** Non-blocking batched flush: writes up to ASYNC_BATCH_CONCURRENCY dirty files at a time without stalling the event loop. */
  async flushAsync(): Promise<void> {
    if (this.closed) return;
    const jobs: Array<{ filePath: string; scopeActor: string | null }> = [];
    if (this.worldDirty && !this.inFlight.has(this.worldFile) && !this.isWedged(this.worldFile)) {
      this.worldDirty = false;
      jobs.push({ filePath: this.worldFile, scopeActor: null });
    }
    for (const actorId of [...this.dirtyActors]) {
      const filePath = this.playerFile(actorId);
      if (this.inFlight.has(filePath) || this.isWedged(filePath)) continue;
      this.dirtyActors.delete(actorId);
      jobs.push({ filePath, scopeActor: actorId });
    }
    if (!jobs.length) {
      if (this.hasRetryableDirty()) this.scheduleFlush();
      return;
    }

    let failed = false;
    for (let i = 0; i < jobs.length; i += ASYNC_BATCH_CONCURRENCY) {
      if (this.closed) return;
      const chunk = jobs.slice(i, i + ASYNC_BATCH_CONCURRENCY);
      await Promise.all(chunk.map(async ({ filePath, scopeActor }) => {
        if (this.closed) return;
        this.inFlight.add(filePath);
        try {
          const data = this.buildPayload(scopeActor);
          await writePrivateAsync(filePath, data);
        } catch (e: any) {
          failed = true;
          if (scopeActor) this.dirtyActors.add(scopeActor);
          else this.worldDirty = true;
          console.error(`[play-values] failed to write ${filePath}: ${e?.message ?? e}`);
        } finally {
          this.inFlight.delete(filePath);
        }
      }));
    }

    if (!this.closed && (failed || this.hasRetryableDirty())) {
      this.scheduleFlush();
    }
  }

  /** Synchronous flush for clean process shutdown (server/server.ts SIGINT/SIGTERM). */
  flush() {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.worldDirty) {
      if (this.writeScopeSync(this.worldFile, null)) {
        this.worldDirty = false;
      }
    }
    for (const actorId of [...this.dirtyActors]) {
      if (this.writeScopeSync(this.playerFile(actorId), actorId)) {
        this.dirtyActors.delete(actorId);
      }
    }
  }

  private writeScopeSync(filePath: string, scopeActor: string | null): boolean {
    if (this.isWedged(filePath)) return false;
    try {
      mkdirDurable(path.dirname(filePath));
      writePrivate(filePath, this.buildPayload(scopeActor));
      return true;
    } catch (e: any) {
      console.error(`[play-values] failed to write ${filePath}: ${e?.message ?? e}`);
      return false;
    }
  }
}
