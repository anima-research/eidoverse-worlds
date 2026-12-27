import { checkDisplayName } from "./display-names.ts";
import { existsSync, readdirSync } from "node:fs";
import { fileIncludes } from "./durable.ts";
import { join } from "node:path";
import { TRUST_NAMES } from "./config.ts";
import { checkHello, missingFeatures, versionLine } from "../shared/protocol/hello.js";
import { worldDecision } from "../shared/protocol/features.js";
const RENAME_COOLDOWN_MS = envNumber("RENAME_COOLDOWN_DAYS", 7) * 86400000;
import { PORT, HOST, JOIN_TOKEN, RENDERER_TOKEN, RECORD, ROOT, WORLDS_DIR, LIBRARY_DIR, OPT_DIR, MSG_RATE, JOIN_RATE, JOIN_BURST, FRAME_MS, FRAME_SKIP_BUFFERED, PRESENCE_STALL_MS, SCREENSHOT_TIMEOUT_MS, SCREENSHOT_SWEEP_GRACE_MS, SCREENSHOT_SWEEP_EVERY_MS, INFERENCE_ALLOW_SOFTWARE_STREAM, UPLOAD_CAP } from "./config.ts";
import { isExtrasLayout } from "./extras-layout.ts";
import { inferenceBudget } from "./inference-budget.ts";
import { type IdentitySession, agentTokens, accountOf, worldCaller } from "./auth.ts";
import { addrSanctionsFor, saveAddrSanctions, notPersisted } from "./moderation.ts";
import { entryFor, accessInfoOf, whoOf, settleAccess, sweepAccess, setLoadedWorlds, unavailable, unavailableClose, worldStatusFor, type WorldStatus, type Expel } from "./access.ts";
import { isOperator, mintSetupToken } from "./operators.ts";
import { setupLine } from "./setup.ts";
import { resolveLibFile } from "./lib-file.ts";
import { bodyProfileForAvatarPath } from "./vrm-height.ts";
import { standingYFromLyingRoot } from "../shared/presence-wire.js";
import { summarizeGlb } from "./geometry.ts";
import { World, type Client, worlds, getWorld, wireSettledPose, wireRights, authorityNow } from "./world.ts";
import { unwearAllForActor } from "../shared/wear.js";
import { catchUpRangeTrack } from "./range-track.ts";
import { isWorldSaved } from "./world-log.ts";
import { modelsOf } from "./sight.ts";
import { bootNotice, noFoldRefusal, interruptedVisitorText } from "./old-worlds.ts";
import { roleConflictVisitorText, caseConflictOperatorText } from "./role-conflict.ts";
import { warmIndex, roleConflictWorlds, caseConflictWorlds, lookup } from "./world-index.ts";
import { oldFormatRefused, provenWho } from "./upgrade.ts";
import { detach } from "./detach.ts";
import { releaseSocket } from "./ws-count.ts";
import { backupsDirProblem } from "./backups.ts";
import { isNativeSession } from "./native-login.ts";
import { custodyFileIn, directoryFileIn } from "./key-files.ts";
import { requestHandler, actorOf as actorIdOf, dropsMutedCaption, guestSanctionByAddress, requestAs } from "./request-wire.ts";
import { withoutOnceAnim } from "../shared/once-anim.js";
import { FrameRecorder } from "./frames.ts";
import { directoryFor, foldName, accountTag, nameTagKey } from "./directory.ts";
import { route, avatarRoster } from "./routes.ts";
import { joinBriefing } from "./briefing.ts";
import { screenshots } from "./screenshots.ts";
import { registerSystem, startTick } from "./tick.ts";
import { startVideo, retireClient as retireVideo, stateFrame as videoStateFrame } from "./video-sources.ts";
import { MESSAGES } from "./messages.ts";
import { reportsAtJoin, tellReports } from "./reports.ts";
import { sha256 } from "../shared/protocol/hash.js";
import { LIMITS, envNumber, WORLD_NAME_RE } from "./limits.ts";
import { defsFingerprint } from "./defs.ts";
import { seatStore } from "./seats.ts";
import { announceProfileUpdate } from "./seats.ts";
import { PATCH_DIR, ensureServerDirs } from "./config.ts";
import { relayEnabled, bootIncarnation, currentIncarnation, voiceTransport } from "./transport.ts";
import { installSfuTransportGuard } from "./sfu-guard.ts";
import { onVoiceServiceChange, markVoiceDegraded, voiceServiceState } from "./sfu-supervisor.ts";
import { isOwner } from "../shared/protocol/roles.js";
import { inForceOf } from "../shared/protocol/authority.js";
import { newBucket, admitMessage } from "./msg-rate.ts";
import { DEFAULT_BODY } from "../shared/avatar-defs.js";
import { mintSfuCredential, setSfuConsent, setSfuModeratorMute, revokeSfuLeg, sfuDiag,
  sfuAcceptAnswer, sfuAcceptIce, sfuNegotiate, sfuSetPosition, registerSfuSender, admitSfuLeg, liveLegState, sfuLegAdmitted, sfuLegGen, markSfuLegAdmitted } from "./sfu-adapter.ts";
ensureServerDirs();
bootIncarnation(process.env.RELAY_STATE_DIR ?? OPT_DIR);

installSfuTransportGuard((err, kind) => markVoiceDegraded(`${kind}: ${String(err).slice(0, 120)}`));

onVoiceServiceChange((state, incarnation, why) => {
  const msg = JSON.stringify({ type: "voice-service", state, incarnation, reason: why });
  for (const w of worlds.values()) for (const t of w.clients) t.ws.send(msg);
  console.log(`[sfu] voice-service ${state} (${incarnation})`);
});

function retireRelayLeg(w: World, id: string) {
  if (!relayEnabled()) return;
  for (const t of w.clients) if (t.id === id) t.ownsRelayLeg = false;
  const leg = revokeSfuLeg(w.name, id);
  if (leg) {
    const retire = JSON.stringify({ type: "surface-transition",
      id, surface: "voice-relay", gen: null, retired: leg.gen });
    for (const t of w.clients) t.ws.send(retire);
    console.log(`[world:${w.name}] ${id}/voice-relay revoked — gen ${leg.gen}`);
  }
}

/** Embodied primary for `c` (self if embodied, or the live embodied primary a bound `surface: "voice"` aux leg belongs to). */
function sfuPrimaryFor(w: World, c: Client): Client | null {
  if (!c.spectator && (c.surface ?? "world") === "world") return c;
  if (c.surface === "voice" && c.auxBound === true) {
    return [...w.clients].find((t) =>
      !t.spectator && (t.surface ?? "world") === "world" && t.id === c.id && !!t.account && t.account === c.account) ?? null;
  }
  return null;
}

function settledPose(pose: unknown): Record<string, unknown> | null {
  if (!pose) return null;
  // mic/hear/via are a live reading re-sent every packet; remembered, a client would replay a voice state its new session
  // never had
  // t/seq: a sample's capture time and count (spec/PHYSICS.md §5.1) belong to that one sample, never to a remembered body
  const { mic: _mic, hear: _hear, via: _via, t: _t, seq: _seq, ...still } = withoutOnceAnim(pose as Record<string, unknown>);
  if (still.clip === "ragdoll") {
    still.clip = "idle"; delete still.pose;
    const p = still.p as number[] | undefined;
    if (Array.isArray(p) && p.length === 3 && still.bodyMode !== "fall")
      still.p = [p[0], standingYFromLyingRoot(p[1], { floor: still.floor, scale: still.scale }), p[2]];
  }
  delete still.floor;
  return still;
}
wireSettledPose(settledPose);
wireRights(
  (w) => { try { sanctionSweep(w); } catch (err) { console.error(`[world:${w.name}] sanction sweep (rights)`, err); }
    for (const c of w.clients) { try { c.ws.send(JSON.stringify({ type: "your-rights", rights: rightsFor(w, c) })); } catch { } }
    tellReports(w);
    settleAccess(w, expel as Expel); },
);

function retireAuxLeg(w: World, leg: Client, except?: Client) {
  if ((leg.surface ?? "world") === "world" || leg.gen == null) return;
  const retire = JSON.stringify({ type: "surface-transition",
    id: leg.id, surface: leg.surface, gen: null, retired: leg.gen ?? null });
  for (const t of w.clients) if (t !== leg && t !== except) t.ws.send(retire);
}

function reapAuxLegs(w: World, primary: Client, closeReason: string) {
  retireRelayLeg(w, primary.id);
  for (const t of [...w.clients]) {
    if (t !== primary && t.id === primary.id && (t.surface ?? "world") !== "world") {
      retireAuxLeg(w, t, primary);
      screenshots.retire(t);
      w.clients.delete(t); unmap(t.ws);
      t.ws.close?.(4007, closeReason);
      console.log(`[world:${w.name}] ${primary.id}/${t.surface} reaped — ${closeReason}`);
    }
  }
}

type LeaveReason = "left" | "timed-out" | "replaced" | "kicked";

/** ONE shared departure cleanup used by explicit `leave`, `join` travel, `installJoin` takeover, `close(ws)`, and `expel` (#58):
 *  a goodbye and a crash run the exact same cleanup — only the `reason` label on the `leave` broadcast differs. */
function departClient(w: World, c: Client, reason: LeaveReason, auxCloseReason: string, {
  keepMapped = false,
  sameIdTakeover = false,
}: { keepMapped?: boolean; sameIdTakeover?: boolean } = {}) {
  const wasIn = w.clients.delete(c); w.sight.forget(c);
  screenshots.retire(c);
  void retireVideo(c).catch(() => {});
  if (!keepMapped) unmap(c.ws);
  if (!c.superseded) retireAuxLeg(w, c);
  if (c.ownsRelayLeg) {
    c.ownsRelayLeg = false;
    if (c.spectator) retireRelayLeg(w, c.id);
  }
  if (wasIn && !c.spectator) {
    try {
      if (c.lastPose && c.actorId && !c.anonymous) {
        const tracked = c.rangeTrack?.at;
        w.rememberPose(c.actorId, tracked ? { ...c.lastPose, p: [tracked[0], tracked[1], tracked[2]] } : c.lastPose);
      }
    }
    catch (err) { console.error(`[world:${w.name}] rememberPose for ${c.id} on ${reason}`, err); }
    if (!sameIdTakeover) {
      if (c.actorId && c.rangeTrack) w.saveDepartedRange(c.actorId, c.rangeTrack);
      w.dirty.delete(c.id);
      w.broadcast({ type: "leave", id: c.id, reason });
      w.scripts.onPresence("leave", c.id, c.actorId);
      w.speechGate.syncStates(Date.now());
      if (!c.superseded && c.actorId) {
        try {
          w.triggers?.disconnectActor(c.actorId, Date.now());
          if (w.log?.live) unwearAllForActor(w.log.live, c.actorId, { reason });
          w.broadcastPlay();
        } catch (err) { console.error(`[world:${w.name}] trigger disconnect for ${c.id}`, err); }
        w.log?.departed(c.actorId);
      }
      reapAuxLegs(w, c, auxCloseReason);
    } else {
      retireRelayLeg(w, c.id);
    }
  }
  c.stalled = false;
  c.hostStalled = false;
  c.hostStalledAt = undefined;
  c.stallProbedAt = undefined;
  c.rangeTrack = undefined;
  c.world = null;
}

function expel(w: World, target: Client, why: string, until?: number | null, code = 4006) {
  try { target.ws.send(JSON.stringify({ type: "error", error: why, ...(until ? { until } : {}) })); } catch { }
  departClient(w, target, "kicked", "primary removed by moderation");
  target.superseded = true;
  target.ws.close?.(code, code === 4010 ? "access ended" : "removed by moderation");
}

function describe(w: World): string {
  const real = [...w.clients].filter((c) => !c.spectator).length;
  const eyes = w.clients.size - real;
  return `${real} present${eyes ? `, ${eyes} watching` : ""}`;
}

setLoadedWorlds(() => worlds);
registerSystem({ name: "access-sweep", everyMs: Math.max(250, envNumber("ACCESS_SWEEP_MS", 1000)),
  fn: (now) => sweepAccess(worlds.values(), expel as Expel, now) });

registerSystem({ name: "seat-store-poll", everyMs: 5000, fn: () => {
  const ext = seatStore.pollExternalChange();
  if (!ext) return;
  for (const ch of ext.changed) {
    const notified = announceProfileUpdate(ch.name, ch.pose, ext.rev);
    console.log(`[seats] external change ${ch.name}/${ch.pose} rev ${ext.rev} → ${notified} client(s)`);
  }
} });

registerSystem({ name: "physics", everyMs: FRAME_MS, fn: () => {
  for (const w of worlds.values()) { try { w.log?.settle(); } catch (err) { console.error(`[world:${w.name}] physics settle`, err); } }
} });
registerSystem({ name: "triggers", everyMs: 100, fn: (now) => {
  for (const w of worlds.values()) { try { w.stepTriggers(now); } catch (err) { console.error(`[world:${w.name}] triggers`, err); } }
} });
registerSystem({ name: "timers", everyMs: 100, fn: (now) => {
  for (const w of worlds.values()) { try { w.stepTimers(now); } catch (err) { console.error(`[world:${w.name}] timers`, err); } }
} });
registerSystem({ name: "poses", everyMs: FRAME_MS, fn: () => { for (const w of worlds.values()) w.log?.savePoses(); } });
registerSystem({ name: "behaviors", everyMs: 1000, fn: (now) => {
  for (const w of worlds.values()) {
    try { w.scripts.tick(now); } catch (err) { console.error(`[world:${w.name}] behavior tick`, err); }
  }
} });

let defsFp: string | null = null;
registerSystem({ name: "defs-watch", everyMs: 1000, fn: () => {
  const fp = defsFingerprint();
  if (defsFp !== null && fp !== defsFp) {
    const update = JSON.stringify({ type: "defs-updated" });
    let notified = 0;
    for (const w of worlds.values()) for (const c of w.clients) { c.ws.send(update); notified++; }
    console.log(`[defs] changed on disk → defs-updated pushed to ${notified} client(s)`);
  }
  defsFp = fp;
} });

try { custodyFileIn(WORLDS_DIR); directoryFileIn(WORLDS_DIR); } catch (err) { console.error("[boot] key files", err); }

try {
  let woken = 0;
  for (const name of readdirSync(WORLDS_DIR)) {
    try {
      if (!WORLD_NAME_RE.test(name) || !isWorldSaved(name)) continue;
      if (fileIncludes(join(WORLDS_DIR, name, "world.jsonl"), '"script:') && lookup(name).kind === "saved") { getWorld(name); woken++; }   // the boot notice names it (§7 / case-collision)
    } catch (err) { console.error(`[boot] world ${name} peek failed`, err); }
  }
  if (woken) console.log(`[boot] ${woken} scripted world(s) woken — their scripts run with no one in the world`);
} catch (err) { console.error("[boot] world sweep failed", err); }
try { const notice = bootNotice(WORLDS_DIR, roleConflictWorlds(), caseConflictWorlds()); if (notice) console.log(notice); } catch (err) { console.error("[boot] old-world notice failed", err); }
try { await warmIndex((n) => worlds.has(n)); } catch (err) { console.error("[boot] access index failed", err); }
{ const bad = backupsDirProblem(WORLDS_DIR); if (bad) console.log(`[boot] ${bad}. Upgrades of old-format worlds refuse until it is moved.`); }

let nextClientNum = 1;
const clients = new Map<unknown, Client>();
function unmap(ws: unknown) { const c = clients.get(ws); if (c?.actorId && c.anonymous) directoryFor(WORLDS_DIR).release(c.actorId); clients.delete(ws); }
screenshots.setClients(() => clients.values());
screenshots.setAdmission((w, c) => entryFor(accessInfoOf(w), whoOf(c), "watch") === null);
inferenceBudget.configure({ allowSoftwareStream: INFERENCE_ALLOW_SOFTWARE_STREAM });
screenshots.setFrameTimeout(SCREENSHOT_TIMEOUT_MS);
screenshots.setSweepGrace(SCREENSHOT_SWEEP_GRACE_MS);
setInterval(() => { try { screenshots.sweep(); } catch (e) { console.error("[screenshot] sweep failed:", e); } }, SCREENSHOT_SWEEP_EVERY_MS);
let GEN = 0;
const PAGE_SESSION_RE = /^[A-Za-z0-9_-]{8,64}$/;
const presenceSession = (c: Client) => (c.presenceSession ??= crypto.randomUUID());

function sendGeomFollowup(w: World, c: Client, state: Record<string, unknown>) {
  const libs = modelsOf(state);   // only the models this connection's fold names (server/sight.ts)
  (async () => {
    const geom: Record<string, { bbox: unknown }> = {};
    for (const lib of libs) {
      try {
        const file = resolveLibFile(lib);
        const sum = file ? await summarizeGlb(file) : null;
        if (sum?.bbox) geom[lib] = { bbox: sum.bbox };
      } catch { }
    }
    if (c.ws.readyState === 1) {
      c.ws.send(JSON.stringify({ type: "geom", geom }));
    }
  })().catch((err) => console.error(`[world:${w.name}] geom followup`, err));
}

function declarationOf(v: unknown): string | null {
  return typeof v === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(v) ? v : null;
}
function admitJoin(c: Client, ws: { send(d: string): void; close(code?: number, reason?: string): void }, msg: any, auth: IdentitySession | null): World | null {
    const wname = String(msg.world ?? "commons");
    if (!WORLD_NAME_RE.test(wname)) {
      ws.send(JSON.stringify({ type: "error", error: `"${wname}" is not a world name — check the link that brought you here` }));
      c.ws.close?.(4005, "bad world name");
      return null;
    }
    if (c.actorId && c.anonymous) directoryFor(WORLDS_DIR).release(c.actorId);
    c.tokenVerified = false; c.auxBound = false; c.actorId = undefined;
    c.id = (auth ? auth.name : String(msg.id ?? c.id)).slice(0, LIMITS.ID_LEN);
    c.id = c.id.replace(/[\u0000-\u001f\u007f]/g, "").trim();
    c.id = c.id.normalize("NFKC").replace(/\p{Cf}/gu, "").trim();
    {
      const n = checkDisplayName(c.id, { typed: !auth });
      if (n.refused) {
        ws.send(JSON.stringify({ type: "error", code: "name-unusable", error: n.refused }));
        ws.close(4004, "name has markup");
        return null;
      }
      c.id = n.name;
    }
    if (!c.id || /^(world|\*|system|sim)$/i.test(c.id) || /^script:/i.test(c.id) || /^u-[a-z2-7]{20}(?:[a-z2-7]{4})?$/i.test(c.id)) {
      ws.send(JSON.stringify({ type: "error", code: "name-unusable", error: `that name is reserved for the world itself` }));
      ws.close(4004, "reserved name");
      return null;
    }
    {
    const a = String(msg.avatar ?? "");
    c.avatar = !a ? DEFAULT_BODY
      : a.includes("/") ? a
      : (avatarRoster().find((r) => r.name === a)?.path ?? DEFAULT_BODY);
    const prof = bodyProfileForAvatarPath(c.avatar);
    c.contacts = prof.contacts;
    c.bounds = prof.bounds;
    c.reachLimbs = prof.reachLimbs;
  }
    {
      const rawSurface = msg.surface == null ? "world" : String(msg.surface);
      c.surface = rawSurface.toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, LIMITS.SURFACE_LEN);
      if (!c.surface) {
        ws.send(JSON.stringify({ type: "error", error: `unusable surface name — letters, digits, - and _ only` }));
        ws.close(4005, "bad surface");
        unmap(ws);
        return null;
      }
    }
    c.spectator = Boolean(msg.spectate) || Boolean(msg.renderer) || c.surface !== "world";
    // a status the participant DECLARES (PROTOCOL §6a): optional, presence only, relayed with arrive and the snapshot's
    // present list, never inferred from the credential, the client or anything else, never logged, never read by a gate.
    // Absent is undeclared: no word is assumed. One short lowercase word; anything else is no declaration.
    c.declares = declarationOf(msg.declares) ?? undefined;
    if (typeof msg.session === "string" && PAGE_SESSION_RE.test(msg.session)) c.presenceSession = msg.session;
    // #294: only a connection presenting RENDERER_TOKEN with renderer:true may serve screenshots or claim capture
    // (fail closed when RENDERER_TOKEN is unset — never fall back to loopback or untrusted client donors).
    const hasRendererCred = worldCaller({ token: String(msg.token ?? "") }, { allowRendererToken: true }).renderer;
    c.trustedRenderer = Boolean(msg.renderer) && hasRendererCred;
    c.renderer = c.trustedRenderer;
    c.roam = c.trustedRenderer && Boolean(msg.roam);
    screenshots.configure(c, msg.capture);
    {
      const at = agentTokens();
      c.sub = auth ? auth.sub : undefined;
      let account: string | null = auth ? auth.sub : null;
      let agentName: string | null = null;
      const proven = accountOf(String(msg.agentToken ?? ""));
      if (proven && "refused" in proven) {
        ws.send(JSON.stringify({ type: "error", error: proven.refused }));
        c.ws.close?.(4004, "bad agent credential");
        return null;
      }
      if (proven) { account = proven.account; agentName = proven.name; }
      if (agentName) { c.id = checkDisplayName(agentName.slice(0, LIMITS.ID_LEN), { typed: false }).name; c.tokenVerified = true; }
      const reservedAs = [...at.names].find((n) => foldName(n) === foldName(c.id)) ?? null;
      if (reservedAs && account !== `agent:token:${reservedAs}`) {
        console.log(`[perm] join refused: "${c.id}" is a reserved agent name (no proof of that enrolment)`);
        ws.send(JSON.stringify({ type: "error", code: "name-taken", error: `"${c.id}" is a reserved agent name` }));
        c.ws.close?.(4004, "reserved name");
        return null;
      }
      if (!account && TRUST_NAMES) { const keep = typeof msg.account === "string" ? checkDisplayName(msg.account.trim().slice(0, LIMITS.ID_LEN), { typed: false }).name : "";
        account = `local:${(keep || c.id).toLowerCase()}`; }
      if (c.account !== undefined && c.account !== account) {
        ws.send(JSON.stringify({ type: "error", error: "this connection already joined as someone else — reconnect to join as another identity" }));
        c.ws.close?.(4004, "identity is fixed per connection");
        return null;
      }
      c.account = account;
      c.anonymous = !account;
    }
    const unavailableHere = () => { const u = unavailable(wname);
      ws.send(JSON.stringify({ type: "error", code: u.code, error: u.message })); c.ws.close?.(unavailableClose(!!(msg.spectate || msg.renderer)), u.code); return null; };
    { const dir = directoryFor(WORLDS_DIR);
      const answer = (t: WorldStatus) => {
        if (t.kind === "interrupted") { ws.send(JSON.stringify({ type: "error", error: interruptedVisitorText(wname) })); c.ws.close?.(4005, "interrupted conversion"); }
        else if (t.kind === "role-conflict") { ws.send(JSON.stringify({ type: "error", error: roleConflictVisitorText(wname, t.ids) })); c.ws.close?.(4005, "role-conflict world"); }
        else if (t.kind === "case-conflict") { ws.send(JSON.stringify({ type: "error", error: caseConflictOperatorText(wname, t.siblings) })); c.ws.close?.(4005, "case-conflict world"); }
        else if (t.kind === "old") { ws.send(JSON.stringify({ type: "error", error: t.old.visitor, refused: oldFormatRefused(t.old.kind, t.old.visitor, t.operator, t.owner) })); c.ws.close?.(4005, "old-format world"); }
        else if (t.kind === "unavailable") unavailableHere();
        return null; };
      const status = worldStatusFor(wname, { account: c.account ?? null, actorId: c.account ? dir.idOfSub(c.account) : null, trustedRenderer: !!c.trustedRenderer }, provenWho(c, msg));
      if (status instanceof Promise) { detach(status.then(answer), "join", () => ws.send(JSON.stringify({ type: "error", about: "join", error: "the server could not check this world's access just now: try joining again" }))); return null; }
      if (status.kind !== "available") return answer(status); }
    const w = getWorld(wname);
    c.renamed = false; c.renameRefused = undefined;
    const typed = c.id;
    if (!c.spectator) {
      const dir = directoryFor(WORLDS_DIR);
      const taken = (n: string) => [...w.clients].some((o) => o !== c && !o.spectator && foldName(o.id) === foldName(n) && (!c.account || o.account !== c.account))
        || (!!c.anonymous && dir.claimedName(n))
        || (!!c.account && dir.claimedByOther(n, c.account));
      if (taken(c.id)) {
        const base = c.anonymous ? `${c.id} (guest)` : `${c.id}-${accountTag(c.account ?? "", nameTagKey(WORLDS_DIR))}`;
        let n = base.slice(0, LIMITS.ID_LEN), k = 2;
        while (taken(n)) n = `${base.slice(0, LIMITS.ID_LEN - 3)} ${k++}`;
        c.id = n;
      }
    }
    if (!c.spectator && c.account && !auth && !c.tokenVerified) {
      const dir = directoryFor(WORLDS_DIR); const id0 = dir.idOfSub(c.account); const e0 = id0 ? dir.entry(id0) : null;
      if (e0 && foldName(e0.name) !== foldName(c.id)) {
        const until = (e0.renamedAt ?? 0) + RENAME_COOLDOWN_MS;
        if (Date.now() < until) { c.renameRefused = { tried: typed, until }; c.id = e0.name; }
        else c.renamed = foldName(c.id) === foldName(typed);
      }
    }
    { const dir = directoryFor(WORLDS_DIR);
      const kept = c.spectator && c.account ? dir.idOfSub(c.account) : null;
      c.actorId = kept ?? dir.resolve({ sub: c.account ?? null,
        name: c.spectator && c.account ? dir.spectatorName(c.id, c.account, LIMITS.ID_LEN) : c.id }); }
    if (c.renamed && c.actorId) directoryFor(WORLDS_DIR).markRenamed(c.actorId);
    {
      const here = [...w.clients].filter((o) => !o.spectator && (o.surface ?? "world") === "world" && o.actorId !== c.actorId).length;
      const r = entryFor(accessInfoOf(w), whoOf(c), c.spectator ? "watch" : "embody", { here });
      if (r) {
        console.log(`[world:${w.name}] join refused: ${c.id} — ${r.reason}`);
        ws.send(JSON.stringify({ type: "error", error: r.why, ...(r.until ? { until: r.until } : {}) }));
        c.ws.close?.(r.code, r.reason === "full" ? "full" : r.reason === "banned" ? "banned" : "no access");
        return null;
      }
    }
    if (w.log && c.actorId && !isOperator(c.account)) {
      if (c.anonymous && c.addr && !c.spectator && (c.surface ?? "world") === "world") {
        let carried = 0;
        for (const s of addrSanctionsFor(w.name, c.addr)) {
          if (s.kind !== "mute" || inForceOf(w.log.live, c.actorId, "mute").some((m: any) => m.actor === s.actor)) continue;
          w.log.live.appendMod({ actor: s.actor, verb: s.kind, who: c.actorId, ...(s.kind === "mute" ? { channels: s.channels ?? ["voice", "chat"] } : {}), until: s.until, ...(s.reason ? { reason: s.reason } : {}), carried: "address" });
          if (!s.ids.includes(c.actorId)) s.ids.push(c.actorId); carried++;
        }
        if (carried) { saveAddrSanctions(); console.log(`[world:${w.name}] a guest's ${carried} sanction(s) carried to ${c.id} by address`); }
      }
    }
    c.world = w;
    if (c.surface !== "world") {
      const primary = [...w.clients].find(t => t !== c && t.id === c.id && (t.surface ?? "world") === "world" && !t.spectator);
      if (!primary) {
        ws.send(JSON.stringify({ type: "error", error: `no embodied "${c.id}" here to attach a ${c.surface} leg to — join the world first` }));
        ws.close(4008, "aux without primary");
        unmap(ws);
        return null;
      }
      const auxBound = !!c.account && c.account === primary.account;
      if (auxBound) c.auxBound = true;
      if (!auxBound) {
        console.log(`[world:${w.name}] aux refused: "${c.id}"/${c.surface} has no binding to the primary's identity authority`);
        ws.send(JSON.stringify({ type: "error", error: `a ${c.surface} leg for "${c.id}" must present that identity's credential (agent bearer, or the primary's own login)` }));
        ws.close(4009, "unbindable aux");
        unmap(ws);
        return null;
      }
      const auxCount = [...w.clients].filter(t => t !== c && t.id === c.id
        && (t.surface ?? "world") !== "world" && t.surface !== c.surface).length;
      if (auxCount >= LIMITS.AUX_LEGS) {
        ws.send(JSON.stringify({ type: "error", error: "too many auxiliary legs for this identity" }));
        ws.close(4008, "aux cap");
        unmap(ws);
        return null;
      }
    }
  return w;
}

function installJoin(c: Client, w: World) {
    let retiredGen: number | undefined;
    if (!(c.spectator && c.surface === "world")) {
      for (const other of [...w.clients]) {
        if (other !== c && !!c.account && other.account === c.account
            && (other.surface ?? "world") === c.surface
            && !(other.spectator && (other.surface ?? "world") === "world")) {
          other.superseded = true;
          retiredGen = other.gen;
          const sameId = (c.surface ?? "world") === "world" && !other.spectator && other.id === c.id;
          if (sameId && other.rangeTrack) {
            c.rangeTrack = {
              ...other.rangeTrack,
              at: [...other.rangeTrack.at],
              relayed: other.rangeTrack.relayed ? [...other.rangeTrack.relayed] : null,
              shown: other.rangeTrack.shown ? [...other.rangeTrack.shown] : null,
            };
          }
          departClient(w, other, "replaced", "session takeover", { sameIdTakeover: sameId });
          other.ws.close?.(4002, "session takeover");
          console.log(`[world:${w.name}] ${c.id}/${c.surface} takeover — gen ${other.gen} retired`);
        }
      }
    }
    c.gen = ++GEN;
    c.legGen = w.legGen();
    c.reachTold = undefined;   // whoever joins again (another body, a resync) has forgotten the answers, so each hand gets one again
    c.lastHeardAt = Date.now();
    c.stallProbedAt = undefined;
    c.stalled = false;
    c.hostStalled = false;
  c.hostStalledAt = undefined;
    w.clients.add(c);
    screenshots.noteJoin(c);
    if (c.tokenVerified && !c.spectator) screenshots.prewarm(w);
    if (c.roam) setTimeout(() => { try { screenshots.sweep(); } catch (e) { console.error("[screenshot] sweep failed:", e); } }, 1_000);
    if (c.surface && c.surface !== "world") {
      const transition = JSON.stringify({ type: "surface-transition",
        id: c.id, surface: c.surface, gen: c.gen, retired: retiredGen ?? null });
      for (const t of w.clients) if (t !== c) t.ws.send(transition);
    }
}

function rightsFor(w: World, c: Client) {
  const op = isOperator(c.account);
  const wc = (w.log.live.state().entities?.["@world"]?.c ?? {}) as Record<string, any>;
  const open = !Object.entries(wc).some(([k, v]) => k.startsWith("roles:") && isOwner(v));
  if (!c.actorId) return { role: "basic", roleName: "Basic", rank: 0, permissions: [] as string[], gen: op, fly: op, open };
  const e = w.log.rightsOf(c.actorId); const m = w.log.mutedHere(c.actorId);
  return { role: e.role, roleName: e.name, rank: e.rank, permissions: e.permissions, ...(c.anonymous ? { guest: true } : {}), gen: op || e.permissions.includes("generate"), fly: op || e.permissions.includes("fly"), open,
    ...(m ? { muted: { channels: m.channels, until: m.until } } : {}) };
}
function mutedIn(S: Record<string, unknown>): Record<string, number> {
  const muted: Record<string, number> = {}; for (const [id, x] of Object.entries(S)) if ((x as any).mute) muted[id] = (x as any).mute.until ?? 0;
  return muted;
}
/** The sanctions sweep: every couple of seconds, and right after a moderation act, make
 *  each world's live state match the moderator log by the authority's clock. Nothing is written when a sanction ends;
 *  this is what notices. Per connection it keeps what it last applied, so it acts only on a change:
 *   - voice: the SFU's moderator mute (enforced at ingress) is on while a voice mute is in force;
 *   - rights: the person is told their own state again (your-rights carries muted);
 *   - the muted badges every client draws (mod-state: identity → until), when the set changes. */
export function sanctionSweep(w: World) {
  if (!w.log) return;
  const S = w.log.sanctions();
  for (const c of [...w.clients]) {
    if (c.spectator || (c.surface ?? "world") !== "world" || !c.actorId) continue;
    const x = S[c.actorId] as any; const voice = !!x?.mute?.channels?.includes("voice");
    if (voice !== !!c.sfuMuted && (voice || c.sfuMuted !== undefined)) { try { setSfuModeratorMute(w.name, c.id, voice); } catch (err) { console.error(`[world:${w.name}] sfu mute`, err); } }
    c.sfuMuted = voice;
    const mine = JSON.stringify([x?.mute?.until ?? null, x?.mute?.channels ?? null]);
    if (c.sanctionKey !== mine) { const first = c.sanctionKey === undefined; c.sanctionKey = mine;
      if (!first) { try { c.ws.send(JSON.stringify({ type: "your-rights", rights: rightsFor(w, c) })); } catch { } } }
  }
  const live = new Set([...w.clients].filter((c) => c.sfuMuted).map((c) => c.id));
  for (const id of [...(w.sfuMutedIds ?? [])]) if (!live.has(id)) { try { setSfuModeratorMute(w.name, id, false); } catch { } }
  w.sfuMutedIds = live;
  const muted = mutedIn(S);
  const key = JSON.stringify(muted);
  if (w.modStateKey !== key) { w.modStateKey = key; w.broadcast({ type: "mod-state", muted }); }
}
registerSystem({ name: "sanctions", everyMs: 2000, fn: () => { for (const w of worlds.values()) { try { sanctionSweep(w); } catch (err) { console.error(`[world:${w.name}] sanction sweep`, err); }
  try { w.regateReaches(); } catch (err) { console.error(`[world:${w.name}] re-gating reaches`, err); } } } });

/** The join's chat window. Speech is arrival-only, so `chatTotal` counts the says this reader can page back to: the master
 *  log's for a reader with no floor (readChat), else only those since their arrival. `floored` says which, so the client
 *  never promises scrollback the history read will refuse. */
function chatWindowFor(w: World, c: Client) {
  const floor = w.sayFloorFor(c);
  return { recentChat: [], chatTotal: floor === null ? (w.state.chatTotal ?? 0) : w.log.readableSays(floor, c.actorId ?? null), floored: floor !== null };
}
function buildSnapshot(w: World, c: Client) {
    const redactedSays = w.log?.redactedSaySeqs?.() ?? [];
    return {
      type: "snapshot",
      briefing: joinBriefing(),
      you: c.id,
      ...(c.anonymous ? { guest: true } : {}),
      ...(redactedSays.length ? { redactedSays } : {}),
      ...(c.account && !c.tokenVerified ? { renameAfter: (directoryFor(WORLDS_DIR).entry(c.actorId ?? "")?.renamedAt ?? 0) + RENAME_COOLDOWN_MS, renameCooldownDays: RENAME_COOLDOWN_MS / 86400000 } : {}),
      ...(c.renameRefused ? { renameRefused: c.renameRefused } : {}),
      ...(c.sub ? { yourSub: c.sub } : {}),
      gen: c.gen,
      voice: relayEnabled(),
      yourSurfaces: [...w.clients]
        .filter(x => x !== c && x.id === c.id && (x.surface ?? "world") !== "world")
        .map(x => ({ surface: x.surface, gen: x.gen })),
      recording: RECORD,
      ...w.log.info(), ...w.sight.snapshotFor(c, w.log.clientSnapshot(actorIdOf(c))),
      ...versionLine(worldDecision(w.log.live).requires),
      chat: chatWindowFor(w, c),
      throughSeq: w.log.snapSeq,
      avatars: avatarRoster(),
      yourRights: rightsFor(w, c),
      restore: c.spectator || !c.actorId ? null : (w.poses[c.actorId] ?? null),
      present: [...w.clients].filter(o => o !== c && !o.spectator).map(o => ({
        id: o.id, avatar: o.avatar, pose: w.sight.poseFor(c, settledPose(o.lastPose)), ...(o.declares ? { declares: o.declares } : {}), session: presenceSession(o),
        ...(isStalled(o) ? { stalled: true } : {}),
        ...(o.actorId ? { actorId: o.actorId } : {}),
        ...(w.log && o.anonymous ? { guest: true } : {}),
        surfaces: [...w.clients]
          .filter(x => x.id === o.id && (x.surface ?? "world") !== "world")
          .map(x => ({ surface: x.surface, gen: x.gen })),
      })),
    };
}

function holdRejoin(c: Client, ws: unknown, raw: string, deliver: (ws: any, raw: string, held: boolean) => void) {
  c.heldRejoin = raw;
  if (c.heldRejoinTimer) return;
  const wait = Math.max(1, Math.ceil((1 - (c.joins?.tokens ?? 0)) * 1000 / JOIN_RATE));
  c.heldRejoinTimer = setTimeout(() => {
    c.heldRejoinTimer = undefined;
    const r = c.heldRejoin; c.heldRejoin = undefined;
    if (!r || clients.get(ws as never) !== c || c.superseded) return;
    try { deliver(ws, r, true); } catch (err) { console.error(`[ws] held re-join for ${c.id}`, err); }
  }, wait);
}

const isStalled = (c: Client) => !!(c.stalled || c.hostStalled);

function noteClientHeard(c: Client, now: number) {
  const wasStalled = isStalled(c);
  c.lastHeardAt = now;
  c.stallProbedAt = undefined;
  if (c.stalled) {
    c.stalled = false;
    if (wasStalled && !isStalled(c) && c.world && !c.spectator && (c.surface ?? "world") === "world") {
      c.world.broadcast({ type: "presence", id: c.id, stalled: false }, c);
    }
  }
}

const server = Bun.serve({
  port: PORT,
  hostname: HOST,
  // Bun's default idleTimeout (10 s with no bytes moving, mid-response too) truncates a big download over a slow link;
  // 255 s is its maximum. The WebSocket has its own idle timer (left at Bun's default, 120 s).
  idleTimeout: 255,
  // Bun answers a body past this itself, with a bare 413, before any route runs (its default is 128 MiB): kept at twice
  // the largest cap a route reads to (/upload's UPLOAD_CAP), so a body up to twice that cap is refused by the route, in
  // its words; one larger still gets Bun's bare 413.
  maxRequestBodySize: Math.max(128 * 1024 * 1024, 2 * UPLOAD_CAP),
  async fetch(req, srv) {
    return route(req, srv);
  },
  websocket: {
    maxPayloadLength: LIMITS.WS_MESSAGE_BYTES,
    // every ws callback: a throw out of open/close would exit the process, and close reaches disk (a departure's drop,
    // rememberPose), so an EIO/ENOSPC there must be a log line, never an exit.
    open(ws) {
      try {
        const c: Client = { id: `anon-${nextClientNum++}`, ws, world: null, avatar: "", lastPose: null, spectator: false,
          msgs: newBucket(2 * MSG_RATE), lastHeardAt: Date.now() };
        const data = (ws as unknown as { data?: { sid?: string | null; addr?: string } }).data;
        c.sid = data?.sid ?? null;
        c.addr = data?.addr ?? null;
        c.addrBucket = data?.sockKey ? sha256(`eidoverse-addr:${data.sockKey}`).slice(0, 24) : null;
        clients.set(ws, c);
      } catch (err) {
        console.error(`[ws] open failed server-side:`, err);
      }
    },
    close(ws, code, message) {
      try { releaseSocket((ws as unknown as { data?: { sockKey?: string | null } }).data?.sockKey); } catch { }
      try {
        const c = clients.get(ws);
        if (!c) return;
        if (c.heldRejoinTimer) { clearTimeout(c.heldRejoinTimer); c.heldRejoinTimer = undefined; }
        if (c.bcRing?.length) {
          console.log(`[bc] ${c.id} last breadcrumbs: ${c.bcRing.join(" | ")}`);
        }
        if (c.world) {
          const w = c.world;
          // On Bun 1.4.4, both idle timeouts (frozen client) and TCP drops arrive as 1006 (RFC 6455 §7.4.1, never sent on
          // the wire). The MCPL server closes with 4001 ("host lost") when an agent's host session drops without calling leave.
          // Every clean WebSocket close (1000, 1001, 1005) is a deliberate departure ("left").
          const reason: LeaveReason = (code === 1006 || code === 4001) ? "timed-out" : "left";
          departClient(w, c, reason, "primary session gone");
          console.log(`[world:${w.name}] ${describe(w)} — ${c.id} ${c.spectator ? "stopped watching" : reason}`);
        } else {
          screenshots.retire(c);
          unmap(ws);
        }
      } catch (err) {
        console.error(`[ws] close failed server-side:`, err);
      }
    },
    message: function wsMessage(ws, raw, held = false) {
      const c = clients.get(ws);
      if (!c) return;
      if (c.superseded) return;
      let msg: any;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      if (!msg || typeof msg !== "object" || Array.isArray(msg)) return;

      const now = Date.now();
      if (!held && msg.type !== "leave") noteClientHeard(c, now);
      if (msg.type === "pong") return;
      // host-stalled is sent only on state transitions by an MCPL server:
      // - Clearing a stall (`stalled === false` while currently stalled) is ALWAYS exempt from MSG_RATE so a
      //   recovering host bursting actions within 1 s of stalling can never stay stuck stalled.
      // - Setting `stalled === true` is exempt at most once per second (`c.hostStalledAt`), which still bounds
      //   abusive true/false toggling to at most one pair per second under an exhausted bucket.
      const hostStallExempt = msg.type === "host-stalled"
        && !!c.world && !c.spectator && (c.surface ?? "world") === "world"
        && typeof msg.stalled === "boolean"
        && msg.stalled !== !!c.hostStalled
        && (msg.stalled === false || c.hostStalledAt == null || now - c.hostStalledAt >= 1000);
      const verdict = held || hostStallExempt ? "run" : admitMessage(c.msgs, now, MSG_RATE);
      if (verdict !== "run") {
        if (msg?.type === "request" && verdict === "refuse") { try { ws.send(JSON.stringify({ type: "reply", id: msg.id ?? null, verb: String(msg.verb ?? "").slice(0, 32), ok: false,
          reply: { ok: false, refused: { code: "rate", reason: `more than ${MSG_RATE} messages a second from this connection: this request wasn't run`, fix: "slow down and send it again" } } })); } catch { } }
        return;
      }

      // No message may ever kill the process: a throw in Bun's ws callback EXITS THE SERVER, and a client in a reconnect
      // loop turns one bad request into a crash loop for everyone. Refusals are messages, failures are logs.
      try {
      switch (msg.type) {
        case "host-stalled": {
          // Self-only upstream host liveness (#530): an MCPL server reports when its attached host stops answering
          // transport WS pings, turning into the server's `presence { id, stalled }` without touching voluntary pose.presence.
          if (!c.world || c.spectator || (c.surface ?? "world") !== "world") break;
          if (typeof msg.stalled !== "boolean") break;
          const prevHost = !!c.hostStalled;
          const wasStalled = isStalled(c);
          c.hostStalled = msg.stalled;
          if (prevHost !== msg.stalled) c.hostStalledAt = now;
          const nowStalled = isStalled(c);
          if (wasStalled !== nowStalled) {
            c.world.broadcast({ type: "presence", id: c.id, stalled: nowStalled }, c);
          }
          break;
        }
        case "leave": {
          c.heldRejoin = undefined;
          if (c.heldRejoinTimer) { clearTimeout(c.heldRejoinTimer); c.heldRejoinTimer = undefined; }
          if (c.world) {
            const w = c.world;
            departClient(w, c, "left", "primary left", { keepMapped: true });
            console.log(`[world:${w.name}] ${describe(w)} — ${c.id} ${c.spectator ? "stopped watching" : "left"}`);
            try { ws.send(JSON.stringify({ type: "left", world: w.name })); } catch { }
          } else {
            try { ws.send(JSON.stringify({ type: "left", world: null })); } catch { }
          }
          break;
        }
        case "join": {
          if (JOIN_RATE > 0 && admitMessage(c.joins ??= newBucket(JOIN_BURST), Date.now(), JOIN_RATE, JOIN_BURST) !== "run") {
            if (c.world && String(msg.world ?? "commons") === c.world.name) { holdRejoin(c, ws, String(raw), wsMessage); return; }
            ws.send(JSON.stringify({ type: "error", about: "join", error: "you are joining too often: wait a moment and try again" }));
            return;
          }
          c.heldRejoin = undefined;
          const auth = c.sid ? worldCaller({ sid: c.sid }, { allowSession: true }).session : null;
          if (c.sid && !auth) {
            ws.send(JSON.stringify({ type: "error", error: "your session ended — sign in again" }));
            c.ws.close?.(4003, "session ended");
            return;
          }
          const rendererKey = Boolean(msg.renderer) && worldCaller({ token: String(msg.token ?? "") }, { allowRendererToken: true }).renderer;
          const joinKey = worldCaller({ token: String(msg.token ?? "") }, { allowJoinToken: true }).key;
          if (!auth && JOIN_TOKEN && !joinKey && !rendererKey) {
            ws.send(JSON.stringify({ type: "error", error: "bad or missing join token" }));
            c.ws.close?.(4003, "bad token");
            return;
          }
          if (auth) {
            const need = msg.spectate ? ["worlds:spectate", "worlds:join"] : ["worlds:join"];
            if (!need.some((s) => auth.scopes.includes(s))) {
              ws.send(JSON.stringify({ type: "error", error: msg.spectate ? "your login lacks spectate access" : "your login lacks embodied access — try ?spectate" }));
              c.ws.close?.(4003, "insufficient scope");
              return;
            }
          }
          { const r = checkHello(msg.hello);
            if (r) { ws.send(JSON.stringify(r)); c.ws.close?.(4005, "update-required"); return; } }
          if (c.world) {
            departClient(c.world, c, "left", "primary traveled", { keepMapped: true });
          }
          const w = admitJoin(c, ws, msg, auth);
          if (!w) return;
          if (w.log && msg.replica !== true && (c.surface ?? "world") === "world") {
            ws.send(JSON.stringify({ type: "error", error: noFoldRefusal(w.name, !!auth && isNativeSession(auth)) }));
            ws.close(4005, "this client doesn't fold the log");
            unmap(ws);
            return;
          }
          if (msg.hello !== undefined) {
            const r = missingFeatures(worldDecision(w.log?.live).requires, msg.hello.features);
            if (r) { ws.send(JSON.stringify(r)); ws.close(4005, "unsupported-feature"); unmap(ws); return; }
          }
          c.replica = msg.replica === true;
          installJoin(c, w);
          c.arrivedSeq = w.log.seq;
          // The server's clock, just before the snapshot, for a join that asks
          // (`clock: true`): the world's authority clock, the one frames and
          // clock replies carry (spec/PHYSICS.md §5.1). A browser seeks shared
          // sounds in it, and an agent evaluates motion in it (serverNow in
          // client/lib/server-clock.js and mcpl/agent.ts); both learn it from a
          // message's `t`, until a browser's first round trip lands. The snapshot's own transfer time would
          // bias the first sample, so a small message carries it first. A join
          // that doesn't ask gets the messages it always did, so a client that
          // takes the first message after a join as the snapshot still works.
          if (msg.clock === true) ws.send(JSON.stringify({ type: "clock", t: authorityNow(w) }));
          const snap = buildSnapshot(w, c);
          c.sentSeq = snap.seq;
          c.speechStateKey = undefined;
          ws.send(JSON.stringify(snap));
          if (w.log) ws.send(JSON.stringify({ type: "mod-state", muted: mutedIn(w.log.sanctions()) }));
          ws.send(JSON.stringify(videoStateFrame()));   // the screens' sources now, not at the next 5 s poll
          if (w.log) ws.send(JSON.stringify(w.log.playSnapshotFor(c.actorId ?? null, !!c.anonymous)));
          sendGeomFollowup(w, c, snap.state);
          if (!c.spectator) w.broadcast({ type: "arrive", id: c.id, avatar: c.avatar, ...(c.declares ? { declares: c.declares } : {}), session: presenceSession(c), ...(c.actorId ? { actorId: c.actorId } : {}), ...(w.log && c.anonymous ? { guest: true } : {}) }, c);
          if (w.log) sanctionSweep(w);
          if (w.log) reportsAtJoin(w, c);
          if (!c.spectator) w.speechGate.syncStates(Date.now());
          if (!c.spectator) w.scripts.onPresence("enter", c.id, c.actorId);
          if (!c.spectator && c.actorId) w.log?.live?.emitEvent?.({ event: "join", from: "@world", thing: null, by: c.actorId, data: { id: c.id }, ts: now });
          console.log(`[world:${w.name}] ${describe(w)}${c.spectator ? ` — ${c.id} watching` : ` — ${c.id} joined`}`);
          break;
        }
        case "sfu-answer": {
          if (!c.world || !relayEnabled()) return;
          const primary = sfuPrimaryFor(c.world, c);
          if (!primary || !c.ownsRelayLeg) return;
          {
            if (sfuLegAdmitted(c.world.name, c.id)) {
              const sdpOk = String(msg.sdp ?? "");
              if (sdpOk.length > 20000) return;
              void sfuAcceptAnswer(c.world.name, c.id, sdpOk, Number((msg as { gen?: unknown }).gen ?? NaN) || undefined);
              return;
            }
            const cl = (msg as { cred?: Record<string, unknown> }).cred;
            const verdict = cl
              ? admitSfuLeg(c.world.name, {
                  world: String(cl.world ?? ""), id: String(cl.id ?? ""),
                  primaryGen: Number(cl.primaryGen ?? -1), mediaGen: Number(cl.mediaGen ?? -1),
                  incarnation: String(cl.incarnation ?? ""), nonce: String(cl.nonce ?? ""),
                }, liveLegState(c.world.name, c.id, primary?.gen))
              : { admit: false as const, reason: "no credential presented" };
            if (verdict.admit) markSfuLegAdmitted(c.world.name, c.id);
            if (!verdict.admit) {
              console.warn(`[sfu] answer REFUSED for ${c.id}: ${verdict.reason}`);
              ws.send(JSON.stringify({ type: "error", error: `voice leg refused: ${verdict.reason}` }));
              revokeSfuLeg(c.world.name, c.id);
              return;
            }
          }
          const sdp = String(msg.sdp ?? "");
          if (sdp.length > 20000) return;
          void sfuAcceptAnswer(c.world.name, c.id, sdp, Number((msg as { gen?: unknown }).gen ?? NaN) || undefined);
          return;
        }
        case "sfu-ice": {
          if (!c.world || !relayEnabled()) return;
          if (!sfuPrimaryFor(c.world, c) || !c.ownsRelayLeg) return;
          sfuAcceptIce(c.world.name, c.id, msg.candidate, typeof msg.gen === "number" ? msg.gen : undefined);
          return;
        }
        case "sfu-pos": {
          if (!c.world || !relayEnabled()) return;
          if (c.spectator || (c.surface ?? "world") !== "world") return;
          const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
          sfuSetPosition(c.world.name, c.id, n(msg.x), n(msg.y), n(msg.z));
          return;
        }
        case "sfu-want-negotiate": {
          // the client added a track and needs an offer: it ASKS, since the server owns every offer (glare)
          if (!c.world || !relayEnabled()) return;
          if (!sfuPrimaryFor(c.world, c) || !c.ownsRelayLeg) return;
          sfuNegotiate(c.world.name, c.id, (payload) => ws.send(JSON.stringify(payload)));
          return;
        }
        case "relay-cred": {
          if (!c.world) return;
          if (!relayEnabled()) { ws.send(JSON.stringify({ type: "error", error: "no voice relay configured" })); return; }
          const primary = sfuPrimaryFor(c.world, c);
          if (!primary || primary.gen == null) {
            ws.send(JSON.stringify({ type: "error", error: "relay-cred is for the embodied primary or its bound voice leg" }));
            return;
          }
          const mediaGen = ++GEN;
          {
            for (const o of c.world.clients) if (o.id === c.id) o.ownsRelayLeg = false;
            c.ownsRelayLeg = true;
            const cred = mintSfuCredential(c.world.name, c.id, primary.gen, mediaGen);
            registerSfuSender(c.world.name, c.id, (payload) => ws.send(JSON.stringify(payload)));
            primary.sfuMuted = undefined;
            if (c.world.log) sanctionSweep(c.world);
            const transition = JSON.stringify({ type: "surface-transition",
              id: c.id, surface: "voice-relay", gen: mediaGen, retired: null });
            for (const t of c.world.clients) if (t !== c) t.ws.send(transition);
            ws.send(JSON.stringify({ type: "relay-cred", ...cred, gen: mediaGen,
              service: { enabled: true, ...voiceServiceState(), transport: "sfu" } }));
            return;
          }
        }
        case "voice-moderate": {
          if (!c.world?.log) return;
          if (c.spectator || (c.surface ?? "world") !== "world") return;
          const w = c.world;
          const target = typeof msg.actorId === "string" ? msg.actorId : [...w.clients].find((t) => t.id === String(msg.id ?? "") && (t.surface ?? "world") === "world" && !t.spectator)?.actorId;
          if (!target) { ws.send(JSON.stringify({ type: "error", error: "nobody here by that name to mute" })); return; }
          const muted = msg.muted === true;
          const minutes = typeof msg.minutes === "number" ? msg.minutes : 60;
          if (!muted && w.log.mutedHere(target, "chat")) { ws.send(JSON.stringify({ type: "error", error: "that mute covers chat too: lift it in Moderation › Bans (or /unmute)" })); return; }
          detach(requestAs(c, ws, w, muted ? "mute" : "unmute", muted ? { who: target, minutes, channels: ["voice"], ...(typeof msg.reason === "string" ? { reason: msg.reason } : {}) } : { who: target })
            .then((r: any) => {
              if (!r?.ok) { ws.send(JSON.stringify({ type: "error", error: r?.refused?.reason ?? "that mute was refused" })); return; }
              sanctionSweep(w);
              const unsaved = guestSanctionByAddress(w, actorIdOf(c), c.id, muted ? "mute" : "unmute", target, typeof msg.reason === "string" ? msg.reason : undefined);
              if (unsaved) ws.send(JSON.stringify({ type: "mod", text: `that mute's address record is ${notPersisted(unsaved)}` }));
              if (muted) for (const t of w.clients) if (t.actorId === target) { try { t.ws.send(JSON.stringify({ type: "moderated", verb: "mute", by: c.id, you: true, channels: ["voice"], until: r.until })); } catch { } }
              const name = [...w.clients].find((t) => t.actorId === target)?.id ?? target;
              const note = JSON.stringify({ type: "voice-moderated", id: name, actorId: target, muted, by: c.id, ...(muted ? { until: r.until } : {}) });
              for (const t of w.clients) { try { t.ws.send(note); } catch { } }
              console.log(`[world:${w.name}] ${c.id} ${muted ? "muted" : "unmuted"} ${name} (${target}) for everyone`);
            }), "voice-moderate");
          return;
        }
        case "voice-consent": {
          if (!c.world || !sfuPrimaryFor(c.world, c)) return;
          if (!relayEnabled()) return;
          const legGen = sfuLegGen(c.world.name, c.id);
          if (legGen != null && !c.ownsRelayLeg) return;
          const r = setSfuConsent(c.world.name, c.id, legGen ?? c.gen ?? 0, msg.recv === true);
          ws.send(JSON.stringify({ type: "voice-consent", recv: msg.recv === true,
            applied: r.changed, ...(r.reason ? { note: r.reason } : {}) }));
          return;
        }
        default: {
          const h = requestHandler(msg.type) ?? (typeof msg.type === "string" && Object.hasOwn(MESSAGES, msg.type) ? MESSAGES[msg.type] : undefined);
          if (h && !dropsMutedCaption(c, String(msg.type))) h({ c, ws, now, expel, sweep: sanctionSweep }, msg);
        }
      }
      } catch (err) {
        console.error(`[ws] "${String(msg?.type)}" from ${c.id} failed server-side:`, err);
        try { ws.send(JSON.stringify({ type: "error", error: "that request failed server-side — it has been logged" })); } catch { }
      }
    },
  },
});

registerSystem({ name: "stage-frames", everyMs: FRAME_MS, fn: () => {
  const frameNow = Date.now();
  for (const w of worlds.values()) {
    try {
    // Clients standing still suppress pose frames for up to 5 s; keep any behind-lag rangeTrack catching up on tick.
    for (const c of w.clients) if (!c.spectator && (c.surface ?? "world") === "world") catchUpRangeTrack(c, frameNow);
    if (w.dirty.size === 0) continue;
    // Commit relayed tracked+shown positions and re-gate standing reaches BEFORE serializing this frame,
    // so drawn hands and range/consent gating agree on the exact frame peers receive (zero 1-frame leak).
    w.commitRelayedPoses(w.dirty.keys());
    for (const c of w.clients) { if ((c.lastPose as any)?.reach) { w.regateReaches(); break; } }
    // t is the AUTHORITY's clock (spec/PHYSICS.md §5.1: max(last entry ts, wall)), never raw wall time: a log can run
    // ahead of the wall clock (physseeds SV1)
    const head = { type: "frame", seq: w.frameSeq++, t: authorityNow(w) }, poses = Object.fromEntries(w.dirty);
    const data = JSON.stringify({ ...head, poses });
    w.dirty.clear();
    // a pose that names a thing a connection without inspect can't perceive (a seat, a held thing pressed use on, a
    // route) goes to it as server/sight.ts posesSeen: one copy for all of them. posesSeen returns the poses themselves
    // when it strips nothing; only a frame it stripped reads each connection's inspect (live: a demotion counts at once)
    const seenPoses = w.sight.posesSeen(poses);
    const seen = seenPoses === poses ? data : JSON.stringify({ ...head, poses: seenPoses });
    for (const c of w.clients) {
      if ((c.ws.getBufferedAmount?.() ?? 0) > FRAME_SKIP_BUFFERED) continue;
      c.ws.send(seen !== data && !w.sight.inspects(c) ? seen : data);
    }
    // the broadcast first: recording is a side effect and its append never throws (server/frames.ts)
    if (RECORD) {
      w.rec ??= new FrameRecorder(join(WORLDS_DIR, w.name), w.name);
      w.rec.append(JSON.stringify([...w.clients].filter((c) => !c.spectator).map((c) => ({ id: c.id, avatar: c.avatar }))), data);
    }
    } catch (err) { console.error(`[world:${w.name}] frame tick`, err); }
  }
} });

if (PRESENCE_STALL_MS > 0) {
  const probeAt = Math.max(1, Math.floor(PRESENCE_STALL_MS / 2));
  const waitAfterProbe = Math.max(1, PRESENCE_STALL_MS - probeAt);
  const everyMs = Math.max(50, Math.min(1000, Math.floor(PRESENCE_STALL_MS / 4)));
  registerSystem({ name: "presence-liveness", everyMs, fn: () => {
    const now = Date.now();
    for (const w of worlds.values()) {
      try {
        for (const c of w.clients) {
          if (c.spectator || c.superseded || (c.surface ?? "world") !== "world") continue;
          const silent = now - (c.lastHeardAt ?? now);
          if (!c.stalled && c.stallProbedAt == null && silent >= probeAt) {
            c.stallProbedAt = now;
            try { c.ws.send(JSON.stringify({ type: "ping" })); } catch { }
          } else if (!c.stalled && c.stallProbedAt != null && silent >= PRESENCE_STALL_MS && now - c.stallProbedAt >= waitAfterProbe) {
            const wasStalled = isStalled(c);
            c.stalled = true;
            if (!wasStalled) w.broadcast({ type: "presence", id: c.id, stalled: true }, c);
          }
        }
      } catch (err) { console.error(`[world:${w.name}] presence-liveness`, err); }
    }
  } });
}

startTick(FRAME_MS);
startVideo(() => worlds.values());

let shuttingDown = false;
// Windows has no SIGTERM: Ctrl+C, Ctrl+Break (SIGBREAK) and closing the console (SIGHUP) run this; taskkill /F can't be caught
// (the next boot then folds the whole log: correct, slower). SIGHUP is Windows-only: nohup's ignore stays on POSIX
for (const sig of ["SIGINT", "SIGTERM", ...(process.platform === "win32" ? ["SIGBREAK", "SIGHUP"] : [])]) {
  process.on(sig, () => {
    if (shuttingDown) process.exit(0);
    shuttingDown = true;
    for (const w of worlds.values()) {
      // ws close handlers never run on exit: everyone connected sleeps where they stand, as on a normal leave
      for (const c of w.clients) {
        if (!c.spectator && !c.superseded && c.lastPose && c.actorId && !c.anonymous) {
          const tracked = c.rangeTrack?.at;
          w.rememberPose(c.actorId, tracked ? { ...c.lastPose, p: [tracked[0], tracked[1], tracked[2]] } : c.lastPose);
        }
      }
      w.log.savePoses();
      w.log.flushPlay();
      w.log.checkpointSim();
      w.log.saveStateCache();
    }
    process.exit(0);
  });
}

console.log(`eidoverse-worlds world server on http://${HOST}:${PORT}`);
console.log(`  library: ${LIBRARY_DIR}`);
console.log(`  worlds:  ${WORLDS_DIR}`);
console.log(relayEnabled() ? "  voice:   on" : "  voice:   off — nobody can talk aloud here. Set VOICE_TRANSPORT=sfu to turn it on (docs/operator/SFU-OPERATOR.md).");
{ const t = mintSetupToken(); if (t) console.log(`  ${setupLine(t)}`); }
if (TRUST_NAMES) console.log(`  ⚠ TRUST_NAMES=1: a typed name IS an account here (local:<name>). Private servers only: anyone who can reach ${HOST}:${PORT} can be anyone.`);
if (!JOIN_TOKEN) console.log("  ⚠ NO JOIN_TOKEN — the server is OPEN. Fine on a tailnet, wrong on a public box.");
if (!existsSync(join(ROOT, "client", "node_modules", "three"))) {
  console.log("  ⚠ client/node_modules is MISSING — browsers will hang at the splash. Run: cd client && bun install");
}
if (!isExtrasLayout(LIBRARY_DIR) && !existsSync(join(LIBRARY_DIR, "eidoverse"))) {
  console.log(`  ⚠ no eidoverse-extras / eidoverse-video library at ${LIBRARY_DIR} — avatars/sky/vegetation will be absent. Set EIDOVERSE_DIR.`);
}
