import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { WORLDS_DIR, STATE_CACHE_EVERY, SIM_CHECKPOINT_EVERY, RATE_POLICY, FORK_MAX_BYTES } from "./config.ts";
import { directoryFor } from "./directory.ts";
import { mkdirDurable, replaceDurable, syncDir, syncFile, syncTree } from "./durable.ts";
import { DEFAULT_SPACE_M, spaceOf } from "../shared/protocol/consent.js";
import { WORK_BUDGET, forkCopy, operatorRepair as authorityOperatorRepair, request as authorityRequest, requestIndexOf, undoDepth, roleIn, isBanned, muteOf, sanctionsNow, effectiveIn, seniorOwnerOf, tick as authorityTick, settle as authoritySettle, checkpointNow as authorityCheckpointNow, presenceEvent, scriptsView, settleOrphans, reachAdmits, reachLetGo, noteRefused, revokeAfter, expireRoles as authorityExpireRoles, drives as authorityDrives, inboxSeen } from "../shared/protocol/authority.js";
import { authorityTime, METER_SCALE } from "./read-meter.ts";
import { UNDO_DEPTH } from "../shared/requests.js";
import { purgedSeqs, txnOutcome, txnRefusal, wedgedOf } from "../shared/protocol/authority/storage.js";
import { LIMITS as SCRIPT_LIMITS } from "../shared/protocol/script-rules.js";
import { DISK } from "../shared/protocol/authority/ctx.js";
import { clientSnapshotOf, langOf, spokenOf } from "../shared/protocol/replica.js";
import { viewState, idOut } from "../shared/protocol/view.js";
import { holdWire } from "../shared/grab.js";
import { hear } from "../shared/chat-window.js";
import { openLive, isWorldDir, isSwapUnfinished, worldDirConflict } from "./live-host.ts";
import { dropCache } from "./state-cache.ts";
import { ENGINE_CATALOGUE, warm, modelsIn } from "./model-catalogue.ts";
import { namedIn } from "../shared/play.js";

type Any = any;
/** One chat line as this server's readers hold it (the chat window, history pages, the attest lookup): a say entry
 *  numbered by its log seq, its actor a display name. */
export type ChatLine = { seq: number; ts: number; actor: string; by?: string; verb: "say"; args: { text: string; to?: string; lang?: string; spoken?: boolean; utt?: number; t0?: number } };
export type WorldView = { entities: Record<string, Any>; terrain: Any; terrainFeatures: Record<string, Any>; terrainTiles: Record<string, number[]>; grass: Any; sky: Any; assets: Any[]; recentChat: Any[]; chatTotal: number; roles: Record<string, Any>; bans: Record<string, Any> };

/** An entry as clients are sent it: without the chain fields (world, head, sig) and an act/say body's salt, which nothing
 *  client-side reads and which dominated a short say's bytes. The log on disk keeps them. Exported for txn-check's T3d. */
export function wireEntry(e: Any) {
  if (!e || typeof e !== "object") return e;
  const { world: _w, head: _h, sig: _s, ...rest } = e;
  if ((rest.kind === "say" || rest.kind === "request") && rest.body && typeof rest.body === "object" && !Array.isArray(rest.body) && "salt" in rest.body) { const { salt: _t, ...b } = rest.body; rest.body = b; }
  return rest;
}
export function isWorldSaved(name: string): boolean { const d = path.join(WORLDS_DIR, name); return isWorldDir(d) && !isSwapUnfinished(d); }

export type LogHost = {
  broadcast(msg: unknown): void;
  /** Per-client gated log broadcast (#67): filters says through SpeechGate and carries `after` + `speech` per listener. */
  broadcastEntries?(from: number, entries: Any[], names: Record<string, string> | null): void;
  rightsChanged(): void;
  speechChanged?(): void;
  debug(kind: string, detail: Record<string, unknown>): void;
  /** who is here (embodied, not spectating): their identity and last known position. Scripts' timers sleep when this
   *  is empty (an `always` timer excepted), and world.near(r) reads it */
  present?(): { id: string; at: number[] | null }[];
  /** send to one identity's embodied leg(s); false when they aren't here */
  toActor?(actor: string, msg: unknown): boolean;
  /** speech is arrival-only: the seq at or below which this identity may not read a say back (null = an admin:
   *  no floor). The World answers from its connections (world.ts sayFloor); the authority's history reads it. */
  sayFloor?(actor: string): number | null;
  /** proximity & audio-volume speech gate (#67): whether `actor` could hear `seq` live */
  sayAudible?(actor: string | null, seq: number): boolean;
  /** proximity & audio-volume script gate (#67): whether a script on `scriptEntityId` may hear a say by `speakerActor` */
  scriptHearsSay?(st: Any, scriptEntityId: string, sponsorActor: string | null, speakerActor: string): boolean;
  /** proximity & audio-volume privacy check (#67): whether `speakerActor` is inside an inOut===0 booth */
  sayIsPrivate?(speakerActor: string): boolean;
  /** body-advertised contact points for `actor` (#14), read from their body asset */
  bodyProfileOf?(actor: string): { contacts: Record<string, Any> | null; bounds: Any; pose: Any } | null;
  /** target-authored clear of active incoming reaches (#183): installs per-leg relay barriers and returns cleared receipts */
  clearIncomingReaches?(target: string, from: string | null, limb: string | null): { from: string; name: string; target: string; limb: string; point: string | null; state: "released" }[];
  /** after a request: every standing pose that carries a reach is held to the tables as they are now, so a hand a consent
   *  no longer allows leaves at once */
  regateReaches?(): void;
  /** broadcast pending play-overlay deltas to connected clients */
  broadcastPlay?(): void;
  /** somebody turned touch off, before the reaches are judged again */
  saidStop?(actor: string): void;
  /** the state was replaced under everyone (a fold cache's re-derive disagreed): every client takes a fresh snapshot */
  resync?(why: string): void;
};

/** What a person can do about a recheck's refusal: reconnecting and sending again helps only
 *  when the connection changed under the request; when world access, the role or operator status changed, sending again from
 *  a new connection meets the same answer. */
export function recheckFix(reason: string): string {
  if (/became a server operator/.test(reason)) return "send it again if you still mean it, as the operator this account is now";
  if (/no longer admits|operator status changed|needs a server operator/.test(reason)) return "sending it again won't change this: what this account may do here changed";
  if (/role here changed/.test(reason)) return "send it again if you still mean it, under your role as it is now";
  return "reconnect, then send it again from the connection that is in the world now";
}

export class WorldLog {
  name: string;
  live: Any;
  private _state!: WorldView;
  get state(): WorldView { if (this.stale) this.freshen(); return this._state; }
  /** the last 256 says (the attest handler's lookup: a voice leg's receipt names one by seq) */
  recentSays: ChatLine[] = [];
  poses: Record<string, unknown> = {};
  private hist: ChatLine[] = [];
  private dir: string;
  private posesPath: string;
  private host: LogHost | null = null;
  stats = { requests: 0, writes: 0 };
  retired = false;
  private retiredAs: Any = WorldLog.RESET;
  retire(as: Any = WorldLog.RESET) { this.retired = true; this.retiredAs = as; this.live.playValues?.close?.(); }
  private static RESET = { ok: false, refused: { code: "reset", reason: "this world was reset while the request waited; it is a new world now", fix: "reload, then send it again" } };
  static HALF_RESET = { ok: false, refused: { code: "reset", reason: "this world's reset failed partway and its log was moved aside, so this world takes no writes until the server's operator puts it back",
    fix: "sending it again won't change that; the world's senior owner may reset it again, which is safe: it finishes the erase, and the old log stays in the archive the first attempt made" } };
  private actors = new Set<string>();
  private names(ids: Iterable<string>) { return directoryFor(WORLDS_DIR).names(ids); }

  constructor(name: string) {
    this.name = name;
    this.dir = path.join(WORLDS_DIR, name);
    this.posesPath = path.join(this.dir, "poses.json");
    this.live = openLive(this.dir, name, { catalogue: ENGINE_CATALOGUE, rate: RATE_POLICY, workClockMs: WORK_BUDGET.ms * METER_SCALE, scriptWallMs: SCRIPT_LIMITS.wallMs * METER_SCALE, present: () => this.host?.present?.() ?? [],
      sayFloor: (a: string) => (this.host?.sayFloor ? this.host.sayFloor(a) : Infinity),
      sayAudible: (a: string, seq: number) => (this.host?.sayAudible ? this.host.sayAudible(a, seq) : true),
      scriptHearsSay: (st: Any, sid: string, sp: string | null, actor: string) => (this.host?.scriptHearsSay ? this.host.scriptHearsSay(st, sid, sp, actor) : true),
      sayIsPrivate: (actor: string) => (this.host?.sayIsPrivate ? this.host.sayIsPrivate(actor) : false),
      bodyProfileOf: (actor: string) => (this.host?.bodyProfileOf ? this.host.bodyProfileOf(actor) : null),
      clearIncomingReaches: (target: string, from: string | null, limb: string | null) => this.host?.clearIncomingReaches?.(target, from, limb) ?? null,
      knownActor: (id: string) => this.knownIds().has(id),
      ...(STATE_CACHE_EVERY > 0 ? { stateCache: { every: STATE_CACHE_EVERY, onRefold: () => { this.stale = true; for (const a of this.live.actors()) this.actors.add(a); this.host?.resync?.("the world was refolded from its log"); } } } : {}),
      ...(SIM_CHECKPOINT_EVERY > 0 ? { simCheckpoint: { every: SIM_CHECKPOINT_EVERY } } : {}) });
    for (const a of this.live.actors()) this.actors.add(a);
    try { const settled = settleOrphans(this.live, []); if (settled.length) console.log(`[world:${name}] settled ${settled.length} hold(s) left from before the restart: ${JSON.stringify(settled).slice(0, 300)}`); }
    catch (err) { console.error(`[world:${name}] settling orphaned holds`, err); }
    if (this.live.exists && this.live.custody()?.sign && this.live.custody().sequencer() !== this.live.entries[0]?.body?.sequencer) {
      const why = "this server doesn't hold the key that signs this world"; console.warn(`[world:${name}] this server can't sign for this world (custody): ${why}`);
      this.loadNotes = [{ skipped: "custody", why }]; }
    const st = this.live.state();
    if (st.status !== "ok") console.warn(`[world:${name}] log folds to '${st.status}': the authority will refuse writes`);
    const altered = (st.diagnostics ?? []).filter(([, c]: Any) => c === "commitment-unredacted");
    if (altered.length) console.warn(`[world:${name}] log was changed outside its purge rule at line(s) ${altered.map(([q]: Any) => q).join(", ")} (a value stripped to its commit, no purge naming it): it reads as unknown. The operator can, with the world closed, restore those lines from a backup of the log and reopen it (each restored whole keeps its commit, so later lines still verify)`);
    this._state = this.view();
    const says: number[] = this.live.saySeqs();
    if (this._state) this._state.chatTotal = Math.max(0, says.length - 40);
    for (const q of says.slice(-40)) this.hearSay(this.live.entries[q]);
    if (fs.existsSync(this.posesPath)) { try { this.poses = JSON.parse(fs.readFileSync(this.posesPath, "utf8")); } catch { } }
    this.standing = warm(Object.values(st.entities ?? {}).map((e: Any) => e.c.model)).catch(() => {});
  }
  private loadNotes: Record<string, unknown>[] = [];
  private standing: Promise<unknown> = Promise.resolve();
  attach(host: LogHost) { this.host = host; for (const n of this.loadNotes) host.debug("custody", n); }

  private view(): WorldView {
    return viewState(this.live.state(), { recentChat: this._state?.recentChat ?? [], chatTotal: this._state?.chatTotal ?? 0 }) as WorldView;
  }
  private sayLine(e: Any): ChatLine {
    const who = (x: string) => directoryFor(WORLDS_DIR).nameOf(x) ?? idOut(x);
    return { seq: e.seq, ts: e.ts, actor: who(String(e.actor)), by: String(e.actor), verb: "say", args: { text: String(e.body?.text ?? ""), ...(e.body?.to ? { to: who(String(e.body.to)) } : {}), ...langOf(e.body), ...spokenOf(e.body) } } as ChatLine;
  }
  private hearSay(e: Any) {
    const line = this.sayLine(e);
    hear(this._state, { actor: line.actor, text: (line.args as Any).text, ts: line.ts, seq: line.seq, lang: line.args.lang });
    this.record(line);
  }
  saveStateCache() { if (!this.retired) this.live.saveCache?.(); }
  flushPlay() { if (!this.retired) this.live.playValues?.flush?.(); }
  playSnapshotFor(actor: string | null, anon = false, reader: Any = {}, others: Iterable<Any> = []) {
    const frame = this.live.play.snapshotFor(actor, this.live.state(), anon);
    return { ...frame, ...this.playNames(frame.values, { ...reader, actorId: actor }, others) };
  }
  playNames(values: Any[], reader: Any = {}, others: Iterable<Any> = []): { names?: Record<string, string> } {
    const ids = namedIn(values, reader, others); return ids.size ? { names: this.names(ids) } : {};
  }
  /** A clean shutdown: a sim checkpoint when the engine's tail is a tenth of SIM_CHECKPOINT_EVERY or more (so the next boot
   *  replays little), before saveStateCache (which then covers it). Never throws: the log is already whole without it. */
  checkpointSim() {
    if (this.retired || SIM_CHECKPOINT_EVERY <= 0 || this.live.state().status !== "ok") return;
    try { authorityCheckpointNow(this.live, { every: Math.ceil(SIM_CHECKPOINT_EVERY / 10) }); } catch (x) { console.warn(`[world:${this.name}] sim checkpoint at shutdown not written: ${(x as Error).message}`); }
  }
  /** the position of the last entry (a `seq`; the chain hash is `headAt`) */
  get seq(): number { return this.live.entries.length - 1; }
  /** The last log seq this world has issued: entries appended after it number above it. */
  get snapSeq(): number { return this.seq; }

  /** One request, as `actor` (an identity the caller has already encoded). Warms any model it names first, so
   *  the authority can measure it; the authority call itself is synchronous.
   *  `still` (optional): the asker's capability (server/request-capability.ts recheck), re-validated after the await and immediately
   *  before the synchronous authority call: null while the asker may still act, else the refusal's words (nothing written).
   *  Never throws: every request ends in a reply carrying its transaction outcome (requestSync). */
  async request(actor: string, verb: string, args: Record<string, unknown> = {}, still?: () => string | null) {
    let gone: string | null | undefined;
    try { await this.standing; await warm(modelsIn(args)); gone = still?.(); }
    catch (err) { console.error(`[world:${this.name}] ${verb.slice(0, 32)} by ${actor}: failed before the authority saw it`, err); return txnRefusal({ outcome: "rolled-back" }); }
    if (gone) return { ok: false, txn: "rolled-back", refused: { code: "superseded", reason: gone, fix: recheckFix(gone) } };
    return this.requestSync(actor, verb, args);
  }
  /** One request through the authority, as a transaction (PROTOCOL §7; storage.js txnOutcome): the reply carries
   *  `txn` (never `outcome`: a body verb's reply uses that word) — committed (ok), rolled-back (a refusal, or a throw before any of it was written) or ambiguous (a durable
   *  write threw, or it was cut off part-way; never ok, code `ambiguous`, `from` = the first seq whose state is unknown).
   *  Persist before publish: lines reach entries only after the disk took them (storage.js append), and whatever reached
   *  entries is published here in a finally, whether the authority returned or threw (a durable line is never left
   *  unpublished: every client's chain would be behind the server's). Never throws. */
  requestSync(actor: string, verb: string, args: Record<string, unknown> = {}) {
    if (this.retired) return { ...this.retiredAs, txn: "rolled-back" };
    this.stats.requests++;
    const live = this.live;
    const from = live.entries.length; const held = this.holdsKey(); const wedgedBefore = wedgedOf(live);
    const t0 = performance.now(), disk0 = DISK.ms; let r: Any = null; let threw: unknown = null;
    try { r = authorityRequest(live, actor, verb, args); if (verb === "consent" && args?.touch === false && r?.ok) this.host?.saidStop?.(actor); }
    catch (err) { threw = err ?? new Error("the authority threw"); }
    finally { this.publish(from, held); }
    const o = txnOutcome(live, from, { threw: threw !== null, error: threw, refused: !!r && typeof r === "object" && r.ok === false, wedgedBefore });
    if (threw !== null) {
      console.error(`[world:${this.name}] ${verb.slice(0, 32)} by ${actor} threw in the authority (${o.outcome}${o.outcome === "ambiguous" ? ` from seq ${o.from}` : ""}):`, threw);
      if (o.outcome === "ambiguous") this.host?.debug("ambiguous", { verb: verb.slice(0, 32), from: o.from, wedged: !!o.wedged, line: `a ${verb.slice(0, 32)} ended ambiguous at seq ${o.from}${o.wedged ? ": storage failed mid-write; writes are refused until the world is reopened" : ""}` });
      r = txnRefusal(o);
    } else if (r && typeof r === "object") { r.txn = o.outcome; }
    // the authority's own time, less what its durable writes waited on the disk (offClock): the busy meter bills work, not fsync
    if (r && typeof r === "object") authorityTime.set(r, Math.max(0, performance.now() - t0 - (DISK.ms - disk0)));
    return r;
  }
  private publish(from: number, held: string) {
    try { if (this.live.entries.length > from) this.afterWrite(from); } catch (err) { console.error(`[world:${this.name}] publishing seq ${from}… failed`, err); }
    try { if (this.holdsKey() !== held) this.host?.broadcast({ type: "holds", world: this.name, holds: this.holds() }); this.forwardInbox(); }
    catch (err) { console.error(`[world:${this.name}] holds/inbox after a request failed`, err); }
    try { this.host?.regateReaches?.(); } catch (err) { console.error(`[world:${this.name}] re-gating reaches after a request failed`, err); }
    try { this.host?.broadcastPlay?.(); } catch (err) { console.error(`[world:${this.name}] broadcasting play values failed`, err); }
  }
  /** A server operator's recorded repair (authority.js operatorRepair: @world's roles/access/default-role/role-defs, unban;
   *  recorded as the operator's act with operator: true). Only server/request-wire.ts's operator-repair reaches it, behind
   *  isOperator. Synchronous, like requestSync: there is no await between the check and the write. */
  operatorRepair(actor: string, verb: string, args: Record<string, unknown> = {}) {
    if (this.retired) return { ...this.retiredAs, txn: "rolled-back" };
    const live = this.live;
    const from = live.entries.length; const held = this.holdsKey(); const wedgedBefore = wedgedOf(live);
    let r: Any = null; let threw: unknown = null;
    try { r = authorityOperatorRepair(live, actor, verb, args); }
    catch (err) { threw = err ?? new Error("the repair threw"); }
    finally { this.publish(from, held); }
    const o = txnOutcome(live, from, { threw: threw !== null, error: threw, refused: !!r && typeof r === "object" && r.ok === false, wedgedBefore });
    if (threw !== null) { console.error(`[world:${this.name}] operator repair ${verb.slice(0, 32)} threw (${o.outcome}):`, threw); return txnRefusal(o); }
    if (r && typeof r === "object") r.txn = o.outcome;
    return r;
  }
  /** Wearer-owned personal-space margin in world metres (0 = off, default DEFAULT_SPACE_M). Private to `to`. */
  consentSpaceOf(to: string): number {
    if (this.retired) return DEFAULT_SPACE_M;
    return spaceOf(this.live.presence, to);
  }
  /** The relay's per-packet question for a reach descriptor aimed at another body (authority.js reachAdmits): presence only,
   *  never a request (nothing appended). The relay tells the reacher (reach-gate.ts). */
  reachAdmits(from: string, to: string, cls: string, extra: { quiet?: boolean; meets?: boolean } = {}) {
    return this.retired ? { ok: false, code: "reset", reason: "this world was reset" } : reachAdmits(this.live, from, to, cls, extra);
  }
  /** The relay refused a presence act on `to`'s body (server/messages.ts bodyRefusal): recorded for `to` to read and counted
   *  toward the cool-down, never said to them (authority.js noteRefused). Presence only. */
  noteRefused(from: string, to: string, cls: string) {
    if (this.retired) return false;
    return noteRefused(this.live, from, to, cls);
  }
  /** What `actor` allows on their body changed outside `consent` (server/messages.ts `unheard`): what they no longer do ends now. */
  consentChanged(actor: string) {
    if (this.retired) return;
    revokeAfter(this.live, actor); this.publish(this.live.entries.length, this.holdsKey());
  }
  /** …and after the packet: which bodies a relayed limb of `from`'s rests on. A yes whose hand is no longer on its body ends
   *  (authority.js reachLetGo). Presence only. */
  reachLetGo(from: string, aimed: Set<string>) {
    if (this.retired) return false;
    return reachLetGo(this.live, from, aimed);
  }
  private inboxSent = new Map<string, number>();
  private forwardInbox() {
    const box = this.live.presence?.inbox as Record<string, { n?: number }[]> | undefined; if (!box || !this.host?.toActor) return;
    for (const [who, msgs] of Object.entries(box)) {
      const sent = this.inboxSent.get(who) ?? 0; const fresh = msgs.filter((m) => (m?.n ?? 0) > sent); if (!fresh.length) continue;
      if (this.host.toActor(who, { type: "body-inbox", world: this.name, messages: inboxSeen(this.live, who, fresh) })) this.inboxSent.set(who, fresh[fresh.length - 1].n ?? sent);
    }
    for (const who of this.inboxSent.keys()) if (!box[who]) this.inboxSent.delete(who);
  }
  /** Who holds what (the authority's presence plane): {id: {by, hand?, grip? or offset?, second?}} (shared/grab.js
   *  holdWire). Never logged; every client draws a held thing in its holder's hand, so it is sent whenever it changes,
   *  and in every join cut. */
  holds(): Record<string, { by: string }> {
    const out: Record<string, { by: string }> = {};
    for (const [id, h] of Object.entries(this.live.presence.holds ?? {}) as [string, Any][]) out[id] = holdWire(h) as { by: string };
    return out;
  }
  private holdsKey() { return JSON.stringify(this.holds()); }
  /** A person's last connection left (not a takeover): what they held is dropped into the world, and the
   *  authority forgets their body. Their tracked body, if any, is all `leave` needs. */
  departed(actor: string) {
    if (!this.live.presence.bodies?.[actor]) return;
    try { this.requestSync(actor, "leave", {}); } catch (err) { console.error(`[world:${this.name}] leave for ${actor}`, err); }
  }

  /** Scripts: the authority's timers on this server's clock (server.ts calls World.scripts.tick once a second). What they
   *  write goes out like any write. */
  tickScripts() {
    if (this.retired) return;
    if (this.live.state().status !== "ok") return;
    const from = this.live.entries.length;
    try { authorityTick(this.live); } finally { if (this.live.entries.length > from) this.afterWrite(from); }
  }
  /** Timed grants (server/access.ts sweepAccess, every ACCESS_SWEEP_MS): the authority writes the end of every roles:<id> whose
   *  `until` has passed (expire-roles), sent out like any write. → the identities whose grant ended. */
  expireRoles(): string[] {
    if (this.retired || this.live.state().status !== "ok") return [];
    const from = this.live.entries.length; let ended: string[] = [];
    try { ended = authorityExpireRoles(this.live); } finally { if (this.live.entries.length > from) this.afterWrite(from); }
    return ended;
  }
  settle() {
    if (this.retired) return;
    if (this.live.state().status !== "ok") return;
    const from = this.live.entries.length; const held = this.holdsKey();
    try { authoritySettle(this.live); authorityDrives(this.live); }
    finally { if (this.live.entries.length > from) this.afterWrite(from); if (this.holdsKey() !== held) this.host?.broadcast({ type: "holds", world: this.name, holds: this.holds() }); }
  }
  presenceScripts(kind: "enter" | "leave", who: string) {
    if (this.retired) return;
    if (this.live.state().status !== "ok") return;
    const from = this.live.entries.length;
    try { presenceEvent(this.live, kind, who); } finally { if (this.live.entries.length > from) this.afterWrite(from); }
  }
  scriptsView(id?: string, floor: number | null = null, actor: string | null = null) { return scriptsView(this.live, id, floor, actor); }

  private stale = false;
  private afterWrite(from: number) {
    this.stats.writes++;
    const fresh = this.live.entries.slice(from);
    const newActors = [...new Set(fresh.map((e: Any) => e?.actor).filter((a: Any) => typeof a === "string" && !this.actors.has(a)))] as string[];
    newActors.forEach((a) => this.actors.add(a));
    const named = new Set<string>(newActors);
    for (const e of fresh) { if (e?.kind !== "change") continue; let ops: Any[] = []; try { ops = opsOf(e); } catch { }
      for (const o of ops) if (o?.id === "@world" && String(o.comp ?? "").startsWith("roles:")) named.add(String(o.comp).slice(6)); }
    const namesMap = named.size ? this.names(named) : null;
    if (this.host?.broadcastEntries) {
      this.host.broadcastEntries(from, fresh, namesMap);
    } else {
      const msg = { type: "log", world: this.name, from, entries: fresh.map(wireEntry), ...(namesMap ? { names: namesMap } : {}) };
      this.host?.broadcast(msg);
    }
    for (const e of fresh) if (e?.kind === "say") this.hearSay(e);
    this.stale = true;
    const roles = (e: Any) => { try { return e?.kind === "change" && opsOf(e).some((o: Any) => o.id === "@world" && (String(o.comp ?? "").startsWith("roles:") || ["role-defs", "default-role", "access"].includes(o.comp))); } catch { return false; } };
    if (fresh.some(roles)) this.host?.rightsChanged();
    const speech = (e: Any) => { try { return e?.kind === "change" && opsOf(e).some((o: Any) => (o.id === "@world" && o.comp === "speech") || o.comp === "audio-volume" || o.comp === "zone" || o.comp === "disabled" || o.comp === "transform" || o.comp === "parent" || (o.op === "delete" && o.comp === undefined)); } catch { return false; } };
    if (fresh.some(speech)) this.host?.speechChanged?.();
  }
  private record(e: ChatLine) {
    this.hist.push(e); if (this.hist.length > 512) this.hist.splice(0, this.hist.length - 512);
    if (e.verb === "say") { this.recentSays.push(e); if (this.recentSays.length > 256) this.recentSays.shift(); }
  }

  /** A page of chat history, paged back from `before`, each page oldest first (the whole log is in memory: every line ever said here). `floor`:
   *  speech is arrival-only, so a say at or below this log seq isn't read back (null = an admin: every say). `floored` is true
   *  when this reader can't read speech from before they arrived. It is the same on every page, so it says nothing about what
   *  was said before then. */
  readHistory({ before = Infinity, after = -Infinity, limit = 50, verbs = null as Set<string> | null, floor = Infinity as number | null, actor = null as string | null }) {
    if (verbs && !verbs.has("say")) return { entries: [], oldestSeq: null, hasMore: false, floored: floor !== null };
    const out: ChatLine[] = []; let more = false; const E = this.live.entries, S: number[] = this.live.saySeqs();
    for (let k = S.length - 1; k >= 0; k--) { const e = E[S[k]]; if (!e || e.kind !== "say" || e.body?.commitment !== undefined) continue;
      if (floor !== null && !(e.seq > floor)) break;
      if (floor !== null && this.host?.sayAudible && !this.host.sayAudible(actor, e.seq)) continue;
      const seq = e.seq; if (seq >= before) continue; if (seq <= after) break;
      if (out.length === limit) { more = true; break; } out.push(this.sayLine(e)); }
    out.reverse();
    return { entries: out, oldestSeq: out.length ? out[0].seq : null, hasMore: more, floored: floor !== null };
  }
  /** How many says a reader with this arrival floor can read back: `readHistory`'s rule, counted. */
  readableSays(floor: number, actor: string | null = null): number {
    let n = 0; const E = this.live.entries, S: number[] = this.live.saySeqs();
    for (let k = S.length - 1; k >= 0; k--) { const e = E[S[k]]; if (!e || e.kind !== "say" || e.body?.commitment !== undefined) continue;
      if (!(e.seq > floor)) break;
      if (this.host?.sayAudible && !this.host.sayAudible(actor, e.seq)) continue;
      n++; }
    return n;
  }
  private freshen() {
    this.stale = false;
    this._state = this.view();
  }
  roleOf(actor: string): string { return roleIn(this.live.state(), actor, { anon: directoryFor(WORLDS_DIR).entry(actor)?.kind === "anon" }); }
  /** does `actor` hold `permission` now: an ended timed grant is absent at `now`, as the door reads it (access.ts listedIn),
   *  before the authority's sweep writes its end */
  may(actor: string, permission: string, now = Date.now()): boolean {
    const st: Any = this.live.state(); const wc = st?.entities?.["@world"]?.c ?? {}; const g = wc[`roles:${actor}`];
    const ended = g && typeof g === "object" && Number.isSafeInteger(g.until) && g.until <= now;
    const view = ended ? { ...st, entities: { ...st.entities, "@world": { ...st.entities["@world"], c: Object.fromEntries(Object.entries(wc).filter(([k]) => k !== `roles:${actor}`)) } } } : st;
    return effectiveIn(view, actor, { anon: directoryFor(WORLDS_DIR).entry(actor)?.kind === "anon" })?.can?.[permission] === true;
  }
  /** Every identity this world knows: the actors its log names, the roles it holds, the people its moderator log
   *  names, and everyone whose body it remembers (they were here, even if they never wrote anything). A name lookup —
   *  request-wire.ts whois — is scoped to these, never the whole directory. */
  knownIds(): Set<string> {
    const out = new Set<string>([...this.actors, ...Object.keys(this.poses)]);
    for (const k of Object.keys(this.live.state().entities?.["@world"]?.c ?? {})) if (k.startsWith("roles:")) out.add(k.slice(6));
    for (const m of this.live.mod ?? []) if (typeof m?.who === "string") out.add(m.who);
    for (const id of [...out]) if (!/^u-[a-z2-7]{20}(?:[a-z2-7]{4})?$/.test(id)) out.delete(id);
    return out;
  }
  bannedHere(actor: string): boolean { return isBanned(this.live, actor); }
  private anon(actor: string) { return directoryFor(WORLDS_DIR).entry(actor)?.kind === "anon"; }
  /** What this identity may do here, from the authority (roles.js effectiveOf): {role, name, rank, can, permissions}. */
  rightsOf(actor: string) { return effectiveIn(this.live.state(), actor, { anon: this.anon(actor) }); }
  /** A mute in force here (voice or chat): {until, by, reason?} or null. */
  mutedHere(actor: string, channel?: "voice" | "chat"): Any { return muteOf(this.live, actor, channel); }
  sanctions(): Record<string, Any> { return sanctionsNow(this.live); }
  seniorOwner(): string | null { return seniorOwnerOf(this.live); }
  /** @world.access ({join, max?, soft?}) or null. */
  access(): Any { const a = this.live.state().entities?.["@world"]?.c?.access; return a && typeof a === "object" ? a : null; }
  listedHere(actor: string): boolean { return !!this.live.state().entities?.["@world"]?.c?.[`roles:${actor}`]; }
  /** What a client that folds the log adopts at join: the fold itself (shared/protocol/replica.js wireState), its head, and
   *  the asker's own acts that undo could still take back (newest last), so Ctrl+Z survives a reload. */
  clientSnapshot(actor: string) {
    const X = requestIndexOf(this.live); const E = this.live.entries;
    const acts: number[] = X.actsOf.get(actor) ?? [], mine: number[] = [];
    for (let k = acts.length - 1; k >= 0 && mine.length < UNDO_DEPTH; k--) { const q = acts[k]; if (X.undone.has(q) || !X.resultOf.has(q)) continue;   // the index first: an entry may be read off the disk
      const verb = E[q].verb; if (verb === "undo" ? undoDepth(this.live, q) % 2 === 0 : !["create-world", "throw", "drop", "leave", "move", "grab"].includes(verb)) mine.push(q); }
    mine.reverse();
    return { ...clientSnapshotOf(this.live), mine, actor, names: this.names([...this.actors, actor]), holds: this.holds() };
  }
  rememberPose(id: string, pose: unknown, settle: (p: unknown) => unknown) {
    if (!pose) return;
    this.poses[id] = settle(pose);
    this.posesDirty = true;
  }
  private posesDirty = false;
  /** Write the remembered poses if any changed: once a tick and at shutdown, however many people left. A failed write is
   *  tried again at the next departure, not every tick. */
  savePoses() {
    if (!this.posesDirty) return;
    this.posesDirty = false;
    try { replaceDurable(this.posesPath, JSON.stringify(this.poses)); } catch (err) { console.error(`[world:${this.name}] poses`, err); }
  }
  /** Log seqs of every say whose body has been redacted in this world log (#546).
   *  Carries only integer sequence numbers (never redacted content) so operator-side caches scrub redacted lines. */
  redactedSaySeqs(): number[] {
    const entries = this.live?.entries;
    if (!Array.isArray(entries) || !entries.length) return [];
    return [...purgedSeqs(this.live) as Set<number>].filter((s) => entries[s]?.kind === "say");   // kept with the log: a join doesn't reread it
  }

  info() { return { name: this.name, verbs: "send {type: 'request', id, verb, args}; reply {type: 'reply', id, …}" }; }
}

import { opsOf } from "../shared/protocol/fold.js";
import { isOwner } from "../shared/protocol/roles.js";
import { envNumber } from "./limits.ts";
import { WORLD_CREATE_RE, FOUND_NAME_RE, foldWorldName } from "../shared/world-name.js";
import { KNOWN_FEATURES, featureDecision } from "../shared/protocol/features.js";

/** Found a new world in `dir` (which must not hold a world): genesis + the founding act, through the authority. */
export function foundWorld(dir: string, name: string, owner: string, title?: string, now?: () => number, args: Record<string, unknown> = {}) {
  if (!WORLD_CREATE_RE.test(name)) throw new Error(`"${name}" can't be a new world name: 1 to 64 lowercase letters, digits, - or _, starting with a letter or digit`);
  const conflict = worldDirConflict(path.dirname(dir), name);
  if (conflict && conflict !== name) throw new Error(`"${name}" exists under another spelling of its case ("${conflict}"): a world is one name`);
  if (fs.existsSync(path.join(dir, "world.jsonl")) || fs.existsSync(path.join(dir, "log.jsonl"))) throw new Error(`${dir} already holds a world`);
  mkdirDurable(dir);   // the world's directory is named in its parent, which a crash can lose like the log's first line
  const w = openLive(dir, name, { now });
  const acct = /^(human|agent|aid1|local):/.test(owner) ? owner : `local:${owner.toLowerCase()}`;
  const id = directoryFor(path.dirname(dir)).resolve({ sub: acct, name: acct.startsWith("local:") ? owner : acct.split(":").pop()! });
  const r = authorityRequest(w, id, "create-world", { title: title ?? name, ...args });
  if (!r.ok) throw new Error(`founding refused: ${JSON.stringify(r.refused)}`);
  return { worldId: w.worldId, owner: id, account: acct, entries: w.entries.length };
}

const foundersPath = () => path.join(WORLDS_DIR, ".founders.json");
/** The ledger; {} only when there is none yet. An unreadable one throws, so a founding never replaces it. */
export function foundersLedger(): Record<string, { account: string; actor: string; ts: number }> {
  let text: string; try { text = fs.readFileSync(foundersPath(), "utf8"); } catch (e: Any) { if (e?.code === "ENOENT") return {}; throw e; }
  const v = JSON.parse(text); if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("not a JSON object"); return v;
}
/** Why `name` can't be founded (a sentence for the person), or null when it can. */
export function foundRefusal(name: string, exists: (n: string) => boolean): string | null {
  if (!FOUND_NAME_RE.test(name)) return `"${name.slice(0, 40)}" can't be a world's name: 3 to 32 lowercase letters, digits and '-', starting with a letter or digit`;
  if (exists(name)) return `"${name}" isn't available — pick another name`;
  return null;
}
/** Found `name` for `actor` (its owner), recording it in the ledger. Built aside, renamed into place: nothing half-made. */
export function foundOwnedWorld(name: string, actor: string, account: string, title?: string, exists: (n: string) => boolean = (n) => worldDirConflict(WORLDS_DIR, n) !== null, now = Date.now(), template?: unknown):
  { ok: true; worldId: string } | { ok: false; err: string; code?: string } {
  const why = foundRefusal(name, (n) => exists(n) || worldDirConflict(WORLDS_DIR, n) !== null); if (why) return { ok: false, err: why };
  let L: ReturnType<typeof foundersLedger>;
  try { L = foundersLedger(); } catch (e: Any) {
    console.error(`[found] ${foundersPath()} can't be read (${e?.message ?? e}): no world is founded until it's repaired`);
    return { ok: false, err: "this server's record of who founded which world can't be read, so no world can be founded until its operator repairs it" };
  }
  const dest = path.join(WORLDS_DIR, name);
  const tmp = path.join(WORLDS_DIR, `.founding-${name}-${crypto.randomBytes(4).toString("hex")}`);
  let rowWritten = false, renamed = false;
  try {
    fs.mkdirSync(tmp, { recursive: true });
    const w = openLive(tmp, name, { catalogue: ENGINE_CATALOGUE });
    const r = authorityRequest(w, actor, "create-world", { title: String(title || name).slice(0, 80), ...(template !== undefined ? { template } : {}) });
    if (!r.ok) {
      fs.rmSync(tmp, { recursive: true, force: true });
      return { ok: false, ...(r.refused?.code ? { code: r.refused.code } : {}), err: `the authority refused the founding: ${r.refused?.reason}` };
    }
    if (fs.existsSync(dest) || worldDirConflict(WORLDS_DIR, name) !== null) throw new Error(`"${name}" isn't available — pick another name`);
    replaceDurable(foundersPath(), JSON.stringify({ ...L, [name]: { account, actor, ts: now } }, null, 1)); rowWritten = true;
    fs.renameSync(tmp, dest); renamed = true;
    try { syncDir(WORLDS_DIR); } catch (e) { console.warn(`[world] "${name}" founded, but ${WORLDS_DIR} wasn't synced (its name may not survive a crash just now): ${e}`); }
    return { ok: true, worldId: w.worldId };
  } catch (e: Any) {
    fs.rmSync(tmp, { recursive: true, force: true });
    if (rowWritten && !renamed) try { replaceDurable(foundersPath(), JSON.stringify(L, null, 1)); } catch { }
    return { ok: false, err: String(e?.message ?? e) };
  }
}

const headOf = (live: Any) => live.headAt(live.entries.length - 1);
function parentsFirst(st: Any): string[] {
  const out: string[] = [], seen = new Set<string>();
  const visit = (id: string, depth = 0) => { if (seen.has(id) || depth > 64) return; seen.add(id);
    const p = st.entities[id]?.c.parent?.to; if (typeof p === "string" && st.entities[p]) visit(p, depth + 1); out.push(id); };
  for (const id of Object.keys(st.entities)) if (id !== "@world") visit(id);
  return out;
}
const CHUNK = 400_000;   // bytes of requests per act of a fork's copy (a log line holds at most 1 MiB, §1)
const turn = () => new Promise<void>((r) => setImmediate(r));
async function copyInto(w: Any, actor: string, st: Any, skipWorld: (k: string) => boolean) {
  const reqs: Any[] = [], late: Any[] = [];
  const held = st.entities["@world"]?.c ?? {};
  for (const [k, v] of Object.entries<Any>(held)) if (!skipWorld(k)) reqs.push({ verb: "set", args: { id: "@world", component: k, value: v } });
  for (const k of Object.keys(w.state().entities["@world"]?.c ?? {})) if (!skipWorld(k) && !Object.hasOwn(held, k)) reqs.push({ verb: "delete", args: { id: "@world", component: k } });
  for (const id of parentsFirst(st)) {
    const { model, lock, ...comps } = st.entities[id].c;
    reqs.push({ verb: "create", args: { id, ...(model !== undefined ? { model } : {}), components: comps } });
    if (lock !== undefined) late.push({ verb: "set", args: { id, component: "lock", value: lock } });
  }
  const acts: Any[][] = []; let batch: Any[] = [], size = 0;
  for (const q of [...reqs, ...late]) { const n = Buffer.byteLength(JSON.stringify(q)); if (batch.length && size + n > CHUNK) { acts.push(batch); batch = []; size = 0; await turn(); } batch.push(q); size += n; }
  if (batch.length) acts.push(batch);
  for (const [i, b] of acts.entries()) {
    const r = forkCopy(w, actor, { requests: b, throughLock: true });
    if (!r.ok) { const first = b[0]?.args?.id;
      throw new Error(`the fork failed at step ${i + 1} of ${acts.length}${first !== "@world" && first !== undefined ? ` (starting at ${JSON.stringify(first)})` : ""}, and no fork was created. ${r.refused?.code}: ${r.refused?.reason}`); }
    await turn();
  }
  return acts.length;
}
async function stateBytes(st: Any) {
  let bytes = 0, since = 0;
  for (const e of Object.values<Any>(st.entities)) { const n = Buffer.byteLength(JSON.stringify(e.c)); bytes += n; if ((since += n) > CHUNK) { since = 0; await turn(); } }
  return bytes;
}
const megabytes = (n: number) => String(Number((n / 1_000_000).toFixed(1)));
const megabytesOver = (n: number, cap: number) => { for (let d = 1; d <= 6; d++) { const x = Number((n / 1_000_000).toFixed(d)); if (x > cap / 1_000_000) return String(x); } return String(n / 1_000_000); };
async function sameState(a: Any, b: Any, skipWorld: (k: string) => boolean) {
  const ids = Object.keys(a.entities).sort(), other = Object.keys(b.entities).sort();
  if (ids.length !== other.length || ids.some((id, i) => id !== other[i])) return false;
  const one = (st: Any, id: string) => JSON.stringify(Object.keys(st.entities[id].c).filter((k) => id !== "@world" || !skipWorld(k)).sort().map((k) => [k, st.entities[id].c[k]]));
  let since = 0;
  for (const id of ids) { const x = one(a, id); if (x !== one(b, id)) return false; if ((since += x.length) > CHUNK) { since = 0; await turn(); } }
  return true;
}

const forkersCopying = new Set<string>();
/** Fork: a NEW world (its own genesis, so its own identity) whose founding act names where it came from
 *  ({world, name, seq, head}), holding a copy of the source's current state. Built in a hidden directory and renamed into
 *  place only once its state equals the source's, so a failed fork leaves nothing. Chat history isn't copied: the
 *  source's log stays the record, and the fork links to it. Resolves, never rejects; it yields to the event loop between
 *  acts, so the copy is of the source as it stood when the fork began. One fork at a time per forker.
 *  `stillMay`: the caller's own re-check, asked just before the rename (the world-fork handler's: the world wasn't reset, and
 *  the forker still owns it and isn't banned from it or from the server); "reset" or "denied" refuses the fork. */
export async function forkWorld(src: WorldLog, to: string, forker: string, opts: { stillMay?: () => "reset" | "denied" | null } = {}): Promise<{ ok: true; worldId: string; things: number; acts: number; importedRoles: number } | { ok: false; err: string }> {
  if (!WORLD_CREATE_RE.test(to)) return { ok: false, err: `bad world name "${to}" — 1 to 64 lowercase letters, digits, - and _ only, starting with a letter or digit` };
  if (foldWorldName(to) === foldWorldName(src.name)) return { ok: false, err: "a world can't be copied onto itself" };
  const dest = path.join(WORLDS_DIR, to);
  if (fs.existsSync(dest) || worldDirConflict(WORLDS_DIR, to) !== null) return { ok: false, err: `"${to}" isn't available — pick another name` };
  if (forkersCopying.has(forker)) return { ok: false, err: "you already have a world fork in progress. Wait for it to finish, then try again" };
  const tmp = path.join(WORLDS_DIR, `.forking-${to}-${crypto.randomBytes(4).toString("hex")}`);
  forkersCopying.add(forker);
  try {
    const st = src.live.state();
    const at = src.live.entries.length - 1;   // genesis.parent {world, seq, head}: the merge base (PROTOCOL §13)
    const head = src.live.headAt(at);
    const bytes = await stateBytes(st);
    if (bytes > FORK_MAX_BYTES) throw new Error(`this world is ${megabytesOver(bytes, FORK_MAX_BYTES)} MB of JSON state, over this server's ${megabytes(FORK_MAX_BYTES)} MB fork limit, so no fork was created. Ask the server's operator to raise FORK_MAX_MB`);
    fs.mkdirSync(tmp, { recursive: true });
    const blobs = path.join(WORLDS_DIR, src.name, "blobs");
    if (fs.existsSync(blobs)) { fs.cpSync(blobs, path.join(tmp, "blobs"), { recursive: true }); syncTree(path.join(tmp, "blobs")); }   // cpSync syncs nothing
    const w = openLive(tmp, to, { catalogue: ENGINE_CATALOGUE });
    const title = st.entities["@world"]?.c.about?.name ?? to;
    const req = featureDecision(src.live.entries.slice(0, at + 1), KNOWN_FEATURES).requires;   // a copy declares what its source declared
    const r0 = authorityRequest(w, forker, "create-world", { title, from: { world: src.live.worldId, name: src.name, seq: at, head }, requires: req });
    if (!r0.ok) throw new Error(`founding refused: ${r0.refused?.reason}`);
    const skip = (k: string) => k === `roles:${forker}`;
    const acts = await copyInto(w, forker, st, skip);
    if (!(await sameState(w.state(), st, skip))) throw new Error("the copy doesn't match the source (nothing was kept)");
    if (src.live.entries.slice(at + 1).some((e: Any) => e?.kind === "redaction"))
      throw new Error("fork cancelled: something in this world was redacted while it was being copied, so no fork was created. Try forking again");
    const gone = opts.stillMay?.() ?? null;
    if (gone === "reset") throw new Error("fork cancelled: this world was reset while it was being copied, so no fork was created");
    if (gone === "denied" || !isOwner(roleIn(src.live.state(), forker, { anon: directoryFor(WORLDS_DIR).entry(forker)?.kind === "anon" })) || isBanned(src.live, forker))
      throw new Error("fork cancelled: you are no longer allowed to fork this world, so no fork was created");
    if (fs.existsSync(dest) || worldDirConflict(WORLDS_DIR, to) !== null) throw new Error(`fork cancelled: the name "${to}" was taken while this world was being copied, so no fork was created. Pick another name`);
    fs.renameSync(tmp, dest); syncDir(WORLDS_DIR);
    const dir = directoryFor(WORLDS_DIR);
    const importedRoles = Object.keys(st.entities["@world"]?.c ?? {}).filter((k) => k.startsWith("roles:") && !skip(k) && dir.entry(k.slice(6))?.kind === "imported").length;
    return { ok: true, worldId: w.worldId, things: Object.keys(st.entities).length - 1, acts, importedRoles };
  } catch (e: Any) {
    fs.rmSync(tmp, { recursive: true, force: true });
    return { ok: false, err: String(e?.message ?? e) };
  } finally { forkersCopying.delete(forker); }
}
function keepCopy(from: string, to: string) {
  try { fs.linkSync(from, to); return; } catch (e: Any) { if (!["EPERM", "ENOTSUP", "EXDEV", "EOPNOTSUPP", "ENOSYS"].includes(e?.code)) throw e; }
  fs.copyFileSync(from, to); syncFile(to);
}
/** Reset: the world's log and remembered poses move into reset-<time>/ beside it (archived, never deleted; blobs
 *  stay: they're content), and a fresh genesis is founded by the same owners, its founding act naming the world it
 *  replaced. Returns the archive directory. The caller swaps in a fresh WorldLog and tells everyone present. */
export function resetWorld(log: WorldLog): string {
  const st = log.live.state();
  const held = Object.entries<Any>(st.entities["@world"]?.c ?? {}).filter(([k, v]) => k.startsWith("roles:") && isOwner(v)).map(([k]) => k.slice(6));
  if (!held.length) throw new Error("this world has no owner to found it again");
  const senior = seniorOwnerOf(log.live), owners = senior && held.includes(senior) ? [senior, ...held.filter((o) => o !== senior)] : held;
  const prev = { world: log.live.worldId, name: log.name, head: headOf(log.live) };
  const dir = path.join(WORLDS_DIR, log.name);
  const fresh = path.join(WORLDS_DIR, `.refound-${log.name}-${crypto.randomBytes(4).toString("hex")}`);
  try {
    fs.mkdirSync(fresh, { recursive: true });
    const w = openLive(fresh, log.name, { catalogue: ENGINE_CATALOGUE });
    const r0 = authorityRequest(w, owners[0], "create-world", { title: st.entities["@world"]?.c.about?.name ?? log.name, from: prev });
    if (!r0.ok) throw new Error(`founding again refused: ${r0.refused?.reason}`);
    for (const o of owners.slice(1)) { const r = authorityRequest(w, owners[0], "set", { id: "@world", component: `roles:${o}`, value: { role: "owner" } });
      if (!r.ok) throw new Error(`restoring owner ${o} refused: ${r.refused?.reason}`); }
    const wc = st.entities["@world"]?.c ?? {};
    const now = Date.now();
    const keep: [string, Any][] = Object.entries<Any>(wc).filter(([k, v]) => (k === "access" || k === "default-role" || k === "role-defs"
      || (k.startsWith("roles:") && !isOwner(v))) && !(Number.isSafeInteger(v?.until) && v.until <= now));
    keep.sort(([a], [b]) => (a === "role-defs" ? -1 : b === "role-defs" ? 1 : 0));
    if (!Object.hasOwn(wc, "role-defs")) {
      const rd = authorityRequest(w, owners[0], "delete", { id: "@world", component: "role-defs" });
      if (!rd.ok) throw new Error(`clearing starter role-defs through the reset refused: ${rd.refused?.reason}`);
    }
    for (const [k, v] of keep) { const r = authorityRequest(w, owners[0], "set", { id: "@world", component: k, value: v });
      if (!r.ok) throw new Error(`keeping ${k} through the reset refused: ${r.refused?.reason}`); }
  } catch (e) { fs.rmSync(fresh, { recursive: true, force: true }); throw e; }
  const arch = path.join(dir, `reset-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  mkdirDurable(arch);
  dropCache(dir);
  const logFile = path.join(dir, "world.jsonl"), poses = path.join(dir, "poses.json"), playFile = path.join(dir, "play.json"), playersDir = path.join(dir, "players");
  let linked = false, posesMoved = false, playMoved = false, playersMoved = false;
  try {
    if (fs.existsSync(logFile)) { keepCopy(logFile, path.join(arch, "world.jsonl")); linked = true; }
    if (fs.existsSync(poses)) { fs.renameSync(poses, path.join(arch, "poses.json")); posesMoved = true; }
    if (fs.existsSync(playFile)) { fs.renameSync(playFile, path.join(arch, "play.json")); playMoved = true; }
    if (fs.existsSync(playersDir)) { fs.renameSync(playersDir, path.join(arch, "players")); playersMoved = true; }
    syncDir(arch);
    fs.renameSync(path.join(fresh, "world.jsonl"), logFile);
  } catch (e: Any) { const err: Any = new Error(String(e?.message ?? e)); err.movedTo = arch; err.freshAt = fresh;
    if (posesMoved) try { fs.renameSync(path.join(arch, "poses.json"), poses); } catch { }
    if (playMoved) try { fs.renameSync(path.join(arch, "play.json"), playFile); } catch { }
    if (playersMoved) try { fs.renameSync(path.join(arch, "players"), playersDir); } catch { }
    if (linked) try { fs.unlinkSync(path.join(arch, "world.jsonl")); } catch { } try { fs.rmdirSync(arch); } catch { }
    err.logMoved = !fs.existsSync(logFile); throw err; }
  try { syncDir(dir); } catch (e) { console.warn(`[world] reset: ${dir} wasn't synced after the swap (the fresh log is in place): ${e}`); }
  try { fs.rmSync(fresh, { recursive: true, force: true }); } catch (e) { console.warn(`[world] reset left its scratch directory ${fresh}: ${e}`); }
  return arch;
}
