// bun test/server/caller-recheck-test.ts — /upload (behind JOIN_TOKEN) and /seat-profile ask who the caller is again after
// the body read: a credential revoked (or a session logged out) while the body streams in writes nothing. In-process and
// deterministic: the body stream's second pull() does the revoke, and a stream's second pull runs only once the door is
// reading (the first fills the queue at construction), so the first check has passed by then. Each revoke row has a control.
import { generateKeyPairSync, createPublicKey, sign as cryptoSign } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { suite } from "../gate/suite.ts";
import { until } from "../gate/wait.ts";
const S = suite("door-reresolve");
const check = (n: string, ok: unknown, d?: unknown) => S.check(n, ok, d);
const root = mkdtempSync(join(tmpdir(), "reresolve-"));
process.on("exit", () => rmSync(root, { recursive: true, force: true }));
const tokensPath = join(root, "tokens.json"), OPT = join(root, "opt"), CLIENTLOG = join(root, "clientlogs");
const ENROLLED = { "reresolve-bearer": { id: "uploader" } };
mkdirSync(OPT);
mkdirSync(join(root, "worlds"));
writeFileSync(tokensPath, JSON.stringify(ENROLLED));
const aidPair = generateKeyPairSync("ed25519");
const aidSpki = createPublicKey(aidPair.privateKey).export({ format: "der", type: "spki" }) as Buffer;
const AID_ISSUER_KEY = `ed25519:${aidSpki.subarray(aidSpki.length - 32).toString("base64url")}`;
const AID_ISS = "id.test";
function mintAgentAid1(ttlSec: number): string {
  const now = Math.floor(Date.now() / 1000);
  const payload = { v: 1, iss: AID_ISS, sub: "agent:discord:553001", kind: "agent", name: "ImportBot", aud: "eidoverse", scopes: ["worlds:join"], iat: now, exp: now + ttlSec, jti: `up-${now}-${ttlSec}` };
  const seg = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = cryptoSign(null, Buffer.from(`aid1.${seg}`), aidPair.privateKey);
  return `aid1.${seg}.${sig.toString("base64url")}`;
}
Object.assign(process.env, {
  SKIP_OPT_SWEEP: "1", WORLDS_DIR: join(root, "worlds"), OPT_DIR: OPT, EIDOVERSE_DIR: join(root, "lib"), JOIN_TOKEN: "door-key",
  AGENT_TOKENS_PATH: tokensPath, SESSIONS_PATH: join(root, "sessions.json"), CLIENTLOG_DIR: CLIENTLOG, KTX2_TOKTX: "",
  HN_ISSUER_KEY: AID_ISSUER_KEY, HN_ISS: AID_ISS, HN_AUD: "eidoverse",
  UPLOAD_CAP_MB: "1",   // this suite's own cap: its over-cap row is 1.5 MB whatever the server's default is
});
const { handleUpload } = await import("../../server/upload.ts");
const { route } = await import("../../server/routes.ts");
const { accountOf, identitySessions } = await import("../../server/auth.ts");
const { seatStore } = await import("../../server/seats.ts");
const { mintSetupToken, setupOpen, OPERATORS } = await import("../../server/operators.ts");

const png = (() => {   // a 2×2 grayscale PNG: the image door stores it as is, with no optimize pass
  const { PNG } = require("pngjs");
  const p = new PNG({ width: 2, height: 2, colorType: 0, inputColorType: 0, inputHasAlpha: false });
  p.data = Buffer.from([0, 85, 170, 255]);
  return new Uint8Array(PNG.sync.write(p, { colorType: 0, inputColorType: 0, inputHasAlpha: false }));
})();
/** A body in three pulls; the second runs `during` (the revoke) before handing over the rest. */
function bodyThat(bytes: Uint8Array, during: () => void) {
  let pulls = 0; const half = bytes.length >> 1;
  const s = { pulls: 0, ran: false, stream: new ReadableStream<Uint8Array>({ pull(c) {
    s.pulls = ++pulls;
    if (pulls === 1) c.enqueue(bytes.slice(0, half));
    else if (pulls === 2) { during(); s.ran = true; c.enqueue(bytes.slice(half)); }
    else c.close();
  } }) };
  return s;
}
const storedImages = () => { try { return readdirSync(join(OPT, "store", "images")).filter((f) => f !== "manifest.json"); } catch { return []; } };
const srvAt = (address: string) => ({ requestIP: () => ({ address }), upgrade: () => false });
const revokeToken = () => writeFileSync(tokensPath, "{}");
const enrol = () => writeFileSync(tokensPath, JSON.stringify(ENROLLED));
let n = 0;
async function upload(headers: Record<string, string>, during: () => void, png0 = png) {
  const body = bodyThat(png0, during), url = new URL(`http://x/upload?as=image&name=r${n}.png`);
  const r = await handleUpload(new Request(url, { method: "POST", headers, body: body.stream }), url, srvAt(`198.51.100.${++n}`));
  return { status: r.status, text: await r.text(), body };
}
const bearer = { authorization: "Bearer reresolve-bearer" };

// ---- /upload, an enrolled bearer ----
check("setup: the bearer is enrolled", "account" in (accountOf("reresolve-bearer") ?? {}));
let validAtRevoke = false;
const revoked = await upload(bearer, () => { validAtRevoke = "account" in (accountOf("reresolve-bearer") ?? {}); revokeToken(); });
check("setup: the revoke ran inside the read, while the bearer was still valid", revoked.body.ran && validAtRevoke, JSON.stringify({ ran: revoked.body.ran, validAtRevoke }));
check("setup: ...and the bearer is gone after it", !("account" in (accountOf("reresolve-bearer") ?? {})));
check("/upload: a bearer revoked during the body read → 401, naming the bearer (not a sign-in)", revoked.status === 401 && /bearer .*could not be confirmed after the read/.test(revoked.text) && !/sign/.test(revoked.text), `${revoked.status} ${revoked.text.slice(0, 120)}`);
check("...and nothing was stored", storedImages().length === 0, storedImages());
enrol();
const kept = await upload(bearer, () => {});
check("control: the same flow with no revoke → 200, stored", kept.status === 200 && kept.body.ran && storedImages().length === 1, `${kept.status} ${kept.text.slice(0, 90)} stored=${storedImages().length}`);

const tooBig = await upload(bearer, revokeToken, new Uint8Array(1_500_000));
check("/upload: a bearer revoked during an over-cap read → 413, the refusal a renewed bearer would get too", tooBig.body.ran && tooBig.status === 413, `${tooBig.status} ${tooBig.text.slice(0, 90)}`);
enrol();

// ---- what is being read at once is bounded: bodies are held whole, so two caps' worth, then "come back" ----
{ let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
  // a body that stays open until released: its first pull hands over a few bytes, its second waits
  const held = (bytes: Uint8Array) => { let pulls = 0; return new ReadableStream<Uint8Array>({ async pull(c) { if (++pulls === 1) c.enqueue(bytes.slice(0, 8)); else { await gate; c.enqueue(bytes.slice(8)); c.close(); } } }); };
  const send = (body: ReadableStream<Uint8Array> | Uint8Array, length?: number) => { const url = new URL(`http://x/upload?as=image&name=f${n}.png`);
    return handleUpload(new Request(url, { method: "POST", headers: { ...bearer, ...(length ? { "content-length": String(length) } : {}) }, body }), url, srvAt(`198.51.100.${++n}`)); };
  const a = send(held(png)), b = send(held(png));   // no stated length: each counts as a whole cap, and both are being read (the file `kept` stored: nothing new lands)
  const small = await send(png, png.length);   // a small upload that says its size: over the two caps by its few bytes
  check("/upload: with two caps' worth of bodies being read, another upload is asked to come back: 503, retry-after", small.status === 503 && small.headers.get("retry-after") === "5" && /^busy: other uploads are being read/.test(await small.text()), `${small.status}`);
  release();
  const [ra, rb] = await Promise.all([a, b]);
  check("...and the two being read finish as they would have", ra.status === 200 && rb.status === 200, `${ra.status} ${rb.status}`);
  const after = await send(png, png.length);
  check("...and once they are done the next upload is taken", after.status === 200, `${after.status} ${(await after.text()).slice(0, 80)}`); }

// ---- /upload, a session that logs out during the read ----
const sid = "a".repeat(64);
const signIn = () => identitySessions.set(sid, { sub: "human:discord:8880001", name: "Reader", scopes: ["worlds:join"], exp: Date.now() + 600_000 });
signIn();
const cookie = { cookie: `ew_sess=${sid}`, "sec-fetch-site": "same-origin" };
const png2 = (() => { const b = png.slice(); b[b.length - 5] ^= 1; return b; })();   // another hash (the IEND CRC's byte: still a PNG to the sniffer)
const loggedOut = await upload(cookie, () => identitySessions.delete(sid), png2);
check("/upload: a session logged out during the body read → 401", loggedOut.body.ran && loggedOut.status === 401, `${loggedOut.status} ${loggedOut.text.slice(0, 90)}`);
check("...and nothing was stored", storedImages().length === 1, storedImages());
signIn();
const stayed = await upload(cookie, () => {}, png2);
check("control: the session that stays signed in → 200", stayed.status === 200, `${stayed.status} ${stayed.text.slice(0, 90)}`);
const png3 = (() => { const b = png.slice(); b[b.length - 6] ^= 1; return b; })();
const gained = await upload({ ...cookie, authorization: "Bearer later-enrolled" }, () =>
  writeFileSync(tokensPath, JSON.stringify({ ...ENROLLED, "later-enrolled": { id: "latecomer" } })), png3);
check("/upload: a session whose request also gains a bearer during the read → 200 (the session it stood on still holds)", gained.body.ran && gained.status === 200, `${gained.status} ${gained.text.slice(0, 90)}`);
enrol();

// ---- /upload, the door key also enrolled as an agent keeps its name in the manifest ----
const manifest = () => JSON.parse(readFileSync(join(OPT, "store", "images", "manifest.json"), "utf8")) as Record<string, { by: string }>;
writeFileSync(tokensPath, JSON.stringify({ ...ENROLLED, "door-key": { id: "keyholder" } }));
const png4 = (() => { const b = png.slice(); b[b.length - 7] ^= 1; return b; })();
const keyed = await upload({ authorization: "Bearer door-key" }, () => {}, png4);
const keyedBy = keyed.status === 200 ? manifest()[JSON.parse(keyed.text).path.split("/").pop().split(".")[0]]?.by : undefined;
check("/upload: the door key enrolled as an agent → stored by that agent's id", keyedBy === "keyholder", `${keyed.status} by=${keyedBy}`);
enrol();

// ---- Gate 1 (#342): Tripo avatar import waits on a subprocess, then installs ----
{
  const makeTripoGlb = () => {
    const j = Buffer.from(JSON.stringify({ asset: { version: "2.0" }, nodes: [{ name: "Hip" }, { name: "L_Thigh" }, { name: "L_Upperarm" }] }));
    const pad = (4 - (j.length % 4)) % 4;
    const jLen = j.length + pad;
    const out = new Uint8Array(20 + jLen);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, out.length, true);
    dv.setUint32(12, jLen, true); dv.setUint32(16, 0x4e4f534a, true);
    out.set(j, 20);
    for (let i = 0; i < pad; i++) out[20 + j.length + i] = 0x20;
    return out;
  };
  const stubScript = join(root, "tripo-stub.ts");
  const startedFlag = join(root, "tripo-started"), releaseFlag = join(root, "tripo-release");
  writeFileSync(stubScript, `
    import { writeFileSync, existsSync } from "node:fs";
    import { join } from "node:path";
    const args = process.argv.slice(2);
    const name = args[args.indexOf("--name") + 1], outDir = args[args.indexOf("--out") + 1];
    writeFileSync(${JSON.stringify(startedFlag)}, "1");
    const poll = setInterval(() => {
      if (!existsSync(${JSON.stringify(releaseFlag)})) return;
      clearInterval(poll);
      writeFileSync(join(outDir, name + ".vrm"), new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 12, 0, 0, 0]));
    }, 10);
  `);
  const tripoGlb = makeTripoGlb();
  const rosterVrm = (name: string) => join(OPT, "eidoverse", "assets", "vrms", `${name}.vrm`);
  enrol();
  rmSync(startedFlag, { force: true }); rmSync(releaseFlag, { force: true });
  const u1 = new URL("http://x/upload?as=avatar&name=tripo_revoked");
  const p1 = handleUpload(new Request(u1, { method: "POST", headers: bearer, body: tripoGlb }), u1, srvAt(`198.51.100.${++n}`), { importScript: stubScript });
  await until("tripo stub started", () => existsSync(startedFlag), { ms: 10_000, step: 10 });
  revokeToken();
  writeFileSync(releaseFlag, "1");
  const r1 = await p1;
  check("#342 Gate 1 (/upload tripo): bearer revoked during import subprocess → 401, nothing in roster",
    r1.status === 401 && !existsSync(rosterVrm("tripo_revoked")) && !existsSync(join(OPT, "tripo_revoked.vrm")),
    `${r1.status} ${(await r1.text()).slice(0, 90)} roster=${existsSync(rosterVrm("tripo_revoked"))}`);

  // Caller P3 (#553): an aid1 that was valid before spawn and merely expires while the import runs is admitted
  rmSync(startedFlag, { force: true }); rmSync(releaseFlag, { force: true });
  const expAt = Math.floor(Date.now() / 1000) + 2;
  const shortAid1 = mintAgentAid1(2);
  const uExp = new URL("http://x/upload?as=avatar&name=tripo_aid1_expired");
  const pExp = handleUpload(new Request(uExp, { method: "POST", headers: { authorization: `Bearer ${shortAid1}` }, body: tripoGlb }), uExp, srvAt(`198.51.100.${++n}`), { importScript: stubScript });
  await until("tripo stub started (aid1 expiry)", () => existsSync(startedFlag), { ms: 10_000, step: 10 });
  await until("aid1 expired past exp", () => Math.floor(Date.now() / 1000) > expAt, { ms: 5_000, step: 50 });
  writeFileSync(releaseFlag, "1");
  const rExp = await pExp;
  check("#342 Gate 1 (/upload tripo, Caller P3): valid aid1 that merely expires during import is admitted",
    rExp.status === 200 && existsSync(rosterVrm("tripo_aid1_expired")),
    `${rExp.status} ${(await rExp.text()).slice(0, 90)} roster=${existsSync(rosterVrm("tripo_aid1_expired"))}`);

  enrol();
  rmSync(startedFlag, { force: true }); rmSync(releaseFlag, { force: true });
  const u2 = new URL("http://x/upload?as=avatar&name=tripo_kept");
  const p2 = handleUpload(new Request(u2, { method: "POST", headers: bearer, body: tripoGlb }), u2, srvAt(`198.51.100.${++n}`), { importScript: stubScript });
  await until("tripo control stub started", () => existsSync(startedFlag), { ms: 10_000, step: 10 });
  writeFileSync(releaseFlag, "1");
  const r2 = await p2;
  check("#342 Gate 1 control: bearer kept during import subprocess → 200, avatar installed in roster",
    r2.status === 200 && existsSync(rosterVrm("tripo_kept")),
    `${r2.status} ${(await r2.text()).slice(0, 90)} roster=${existsSync(rosterVrm("tripo_kept"))}`);
}

// ---- Gate 2 (#342): /seat-profile against the REAL seatStore (body read + cross-process lock wait) ----
{
  const vrmDir = join(OPT, "eidoverse", "assets", "vrms");
  mkdirSync(vrmDir, { recursive: true });
  writeFileSync(join(vrmDir, "bee.vrm"), new Uint8Array([0x67, 0x6c, 0x54, 0x46]));
  const proposal = { avatar: "bee", avatarSha256: "0".repeat(64), pose: "sitchair", unsupported: { refusal: "non-humanoid test" } };
  async function seat(during: () => void) {
    const body = bodyThat(new TextEncoder().encode(JSON.stringify(proposal)), during);
    const r = await route(new Request("http://x/seat-profile", { method: "POST", headers: bearer, body: body.stream }), srvAt("198.51.100.200"));
    return { status: r.status, text: await r.text(), body };
  }
  enrol();
  const seatRevoked = await seat(revokeToken);
  check("/seat-profile: a bearer revoked during the body read → 401, naming the bearer, nothing persisted",
    seatRevoked.body.ran && seatRevoked.status === 401 && /bearer .*could not be confirmed after the read/.test(seatRevoked.text) && seatStore.rev === 0,
    `${seatRevoked.status} ${seatRevoked.text.slice(0, 90)} rev=${seatStore.rev}`);

  // Cross-process lock hold: child process holds seats/.write-lock while POST /seat-profile waits on acquireLock(),
  // revokes the token before releasing the lock, then releases.
  const seatsDir = join(OPT, "seats"), lockFile = join(seatsDir, ".write-lock");
  mkdirSync(seatsDir, { recursive: true });
  const holdLock = async (revokeBeforeRelease: boolean) => {
    const tag = revokeBeforeRelease ? "rev" : "ctrl";
    const lockedFlag = join(root, `seat-locked-${tag}`), bodyReadFlag = join(root, `seat-body-${tag}`);
    rmSync(lockedFlag, { force: true }); rmSync(bodyReadFlag, { force: true });
    const child = Bun.spawn([process.execPath, "-e", `
      import { openSync, writeSync, closeSync, fsyncSync, unlinkSync, writeFileSync, existsSync } from "node:fs";
      const fd = openSync(${JSON.stringify(lockFile)}, "wx");
      writeSync(fd, JSON.stringify({ pid: process.pid, nonce: "ext-hold", ts: Date.now() }));
      fsyncSync(fd); closeSync(fd);
      writeFileSync(${JSON.stringify(lockedFlag)}, "1");
      const poll = setInterval(() => {
        if (!existsSync(${JSON.stringify(bodyReadFlag)})) return;
        clearInterval(poll);
        setTimeout(() => {
          if (${revokeBeforeRelease}) writeFileSync(${JSON.stringify(tokensPath)}, "{}");
          unlinkSync(${JSON.stringify(lockFile)});
        }, 150);
      }, 10);
    `], { stdout: "ignore", stderr: "ignore" });
    await until("child acquired seat-store lock", () => existsSync(lockedFlag) || child.exitCode !== null, { ms: 5_000, step: 10 });
    const bytes = new TextEncoder().encode(JSON.stringify(proposal));
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({ pull(c) {
      if (++pulls === 1) c.enqueue(bytes);
      else { writeFileSync(bodyReadFlag, "1"); c.close(); }
    } });
    const r = await route(new Request("http://x/seat-profile", { method: "POST", headers: bearer, body: stream }), srvAt("198.51.100.201"));
    await child.exited;
    return { status: r.status, text: await r.text() };
  };
  enrol();
  const lockRevoked = await holdLock(true);
  check("#342 Gate 2 (/seat-profile): bearer revoked while waiting on cross-process seat-store lock → 401 before writing, nothing persisted",
    lockRevoked.status === 401 && /bearer .*could not be confirmed before writing/.test(lockRevoked.text) && seatStore.rev === 0,
    `${lockRevoked.status} ${lockRevoked.text.slice(0, 120)} rev=${seatStore.rev}`);
  const revBeforeCtrl = seatStore.rev;
  enrol();
  const lockKept = await holdLock(false);
  check("#342 Gate 2 control: live bearer after cross-process seat-store lock wait → 200, persisted",
    lockKept.status === 200 && seatStore.rev === revBeforeCtrl + 1 && JSON.parse(lockKept.text).rev === revBeforeCtrl + 1,
    `${lockKept.status} ${lockKept.text.slice(0, 90)} rev=${seatStore.rev}`);
}

// ---- Gate 3 (#342): POST /setup re-resolves caller after streaming body read ----
{
  const setupTok = mintSetupToken();
  check("setup: minted setup token while no operator exists", typeof setupTok === "string" && setupOpen());
  const setupBytes = new TextEncoder().encode(JSON.stringify({ token: setupTok }));
  const postSetup = async (headers: Record<string, string>, during: () => void, ip: string) => {
    const body = bodyThat(setupBytes, during);
    const r = await route(new Request("http://x/setup", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: body.stream }), srvAt(ip));
    return { status: r.status, text: await r.text(), body };
  };
  enrol();
  const sRev = await postSetup(bearer, revokeToken, "198.51.100.210");
  check("#342 Gate 3 (/setup): bearer revoked while body streams → 401, no operator installed",
    sRev.body.ran && sRev.status === 401 && setupOpen() && OPERATORS.size === 0,
    `${sRev.status} ${sRev.text.slice(0, 90)} open=${setupOpen()} ops=${OPERATORS.size}`);
  signIn();
  const sLog = await postSetup(cookie, () => identitySessions.delete(sid), "198.51.100.211");
  check("#342 Gate 3 (/setup): session logged out while body streams → 401, no operator installed",
    sLog.body.ran && sLog.status === 401 && setupOpen() && OPERATORS.size === 0,
    `${sLog.status} ${sLog.text.slice(0, 90)} open=${setupOpen()} ops=${OPERATORS.size}`);
  enrol(); signIn();
  const sBearerWins = await postSetup({ ...cookie, ...bearer }, revokeToken, "198.51.100.213");
  check("#342 Gate 3 (/setup): bearer-first suppresses live cookie fallback when bearer is revoked mid-stream → 401",
    sBearerWins.body.ran && sBearerWins.status === 401 && setupOpen() && OPERATORS.size === 0,
    `${sBearerWins.status} ${sBearerWins.text.slice(0, 90)} open=${setupOpen()} ops=${OPERATORS.size}`);
  enrol();
  const sCtrl = await postSetup(bearer, () => {}, "198.51.100.212");
  check("#342 Gate 3 control: bearer kept while body streams → 200, operator installed",
    sCtrl.body.ran && sCtrl.status === 200 && !setupOpen() && OPERATORS.has("agent:token:uploader"),
    `${sCtrl.status} ${sCtrl.text.slice(0, 90)} open=${setupOpen()} ops=${[...OPERATORS].join(",")}`);
}

// ---- Gate 5 (#342): POST /clientlog re-resolves session after streaming body read ----
{
  const logBytes = new TextEncoder().encode("client-log-line-1\n");
  const senderDir = join(CLIENTLOG, "~unknown");
  const senderFiles = () => { try { return readdirSync(senderDir); } catch { return []; } };
  const postLog = async (during: () => void, ip: string) => {
    const body = bodyThat(logBytes, during);
    const r = await route(new Request("http://x/clientlog", {
      method: "POST",
      headers: { ...cookie, "content-length": String(logBytes.length) },
      body: body.stream,
    }), srvAt(ip));
    return { status: r.status, text: await r.text(), body };
  };
  signIn();
  const clRev = await postLog(() => identitySessions.delete(sid), "198.51.100.220");
  check("#342 Gate 5 (/clientlog): session logged out while body streams → 401, nothing appended",
    clRev.body.ran && clRev.status === 401 && senderFiles().length === 0,
    `${clRev.status} ${clRev.text.slice(0, 90)} files=${senderFiles().join(",")}`);
  signIn();
  const clCtrl = await postLog(() => {}, "198.51.100.221");
  check("#342 Gate 5 control: session stays signed in → 200, lines appended under subject",
    clCtrl.body.ran && clCtrl.status === 200 && senderFiles().some((f) => f.includes("human-discord-8880001")),
    `${clCtrl.status} ${clCtrl.text.slice(0, 90)} files=${senderFiles().join(",")}`);
}
S.done();
