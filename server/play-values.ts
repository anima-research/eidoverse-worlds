// server/play-values.ts — server-side play-overlay persistence (<worldDir>/play.json and players/<actorId>.json).
// Single-flight async 1s batched writes (concurrency 4) + synchronous clean-shutdown flush covering both pending and in-flight scopes;
// atomic 0600 writes; never overwrites corrupt files; checks closed before rename so retired worlds never write stale files.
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

async function writePrivateAsync(filePath: string, data: string, isClosed: () => boolean): Promise<boolean> {
  const dir = path.dirname(filePath);
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  if (isClosed()) return false;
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
  if (isClosed()) {
    try { await fsp.unlink(tmp); } catch { }
    return false;
  }
  if (process.platform !== "win32") {
    try { await fsp.chmod(tmp, 0o600); } catch { }
  }
  if (isClosed()) {
    try { await fsp.unlink(tmp); } catch { }
    return false;
  }
  await fsp.rename(tmp, filePath);
  return true;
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
  private inFlightScopes = new Set<string | null>();
  private flushing = false;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  constructor(worldDir: string) {
    this.dir = worldDir;
    this.worldFile = path.join(worldDir, "play.json");
    this.playersDir = path.join(worldDir, "players");
  }

  /** Stop the background flush timer and prevent any pending or in-flight async rename (e.g. when a world is retired). */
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

  private takeNextChunk(): Array<{ filePath: string; scopeActor: string | null }> {
    const chunk: Array<{ filePath: string; scopeActor: string | null }> = [];
    if (this.worldDirty && chunk.length < ASYNC_BATCH_CONCURRENCY) {
      if (!this.isWedged(this.worldFile)) {
        this.worldDirty = false;
        chunk.push({ filePath: this.worldFile, scopeActor: null });
      }
    }
    for (const actorId of [...this.dirtyActors]) {
      if (chunk.length >= ASYNC_BATCH_CONCURRENCY) break;
      const filePath = this.playerFile(actorId);
      if (this.isWedged(filePath)) continue;
      this.dirtyActors.delete(actorId);
      chunk.push({ filePath, scopeActor: actorId });
    }
    return chunk;
  }

  /** Single-flight non-blocking batched flush: pulls each chunk off the dirty sets right when its write starts. */
  async flushAsync(): Promise<void> {
    if (this.closed || this.flushing) return;
    this.flushing = true;
    let failed = false;
    try {
      while (!this.closed) {
        const chunk = this.takeNextChunk();
        if (!chunk.length) break;
        await Promise.all(chunk.map(async ({ filePath, scopeActor }) => {
          if (this.closed) return;
          this.inFlightScopes.add(scopeActor);
          try {
            const data = this.buildPayload(scopeActor);
            await writePrivateAsync(filePath, data, () => this.closed);
          } catch (e: any) {
            failed = true;
            if (!this.closed) {
              if (scopeActor) this.dirtyActors.add(scopeActor);
              else this.worldDirty = true;
            }
            console.error(`[play-values] failed to write ${filePath}: ${e?.message ?? e}`);
          } finally {
            this.inFlightScopes.delete(scopeActor);
          }
        }));
      }
    } finally {
      this.flushing = false;
      if (!this.closed && (failed || this.hasRetryableDirty())) {
        this.scheduleFlush();
      }
    }
  }

  /** Synchronous flush for clean process shutdown: closes async writes and flushes all dirty + in-flight scopes. */
  flush() {
    this.closed = true;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    const scopes = new Set<string | null>();
    if (this.worldDirty) scopes.add(null);
    for (const actorId of this.dirtyActors) scopes.add(actorId);
    for (const scope of this.inFlightScopes) scopes.add(scope);

    for (const scope of scopes) {
      const filePath = scope === null ? this.worldFile : this.playerFile(scope);
      if (this.writeScopeSync(filePath, scope)) {
        if (scope === null) this.worldDirty = false;
        else this.dirtyActors.delete(scope);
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
