// bun test/server/upload-rate-test.ts — /upload's rate window and its byte budgets (a day's bytes, the disk's floor) are the uploader's: 30 uploads a minute for the identity an
// upload stands on (an agent's bearer, a person's sign-in), whatever address it comes from, and for the address when it
// proves none (the door key everyone shares). The agent tool server posts every agent's upload from one address, so a
// window per address would be one window for all of them. In-process: handleUpload with a stand-in for Bun's server.
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { suite } from "../gate/suite.ts";
const S = suite("upload-rate");
const check = (n: string, ok: unknown, d?: unknown) => S.check(n, ok, d);
const root = mkdtempSync(join(tmpdir(), "uploadrate-"));
process.on("exit", () => rmSync(root, { recursive: true, force: true }));
const tokensPath = join(root, "tokens.json"), OPT = join(root, "opt");
mkdirSync(OPT);
// the door key is ALSO enrolled as an agent's bearer here (a host may do that): it is still everyone's key, so it still proves no one
writeFileSync(tokensPath, JSON.stringify({ "rate-bearer-ash": { id: "ash" }, "rate-bearer-birch": { id: "birch" }, "rate-bearer-elm": { id: "elm" }, "rate-bearer-oak": { id: "oak" }, "rate-bearer-pine": { id: "pine" }, "rate-bearer-fir": { id: "fir" }, "rate-bearer-yew": { id: "yew" }, "rate-bearer-larch": { id: "larch" }, "door-key": { id: "keeper" } }));
Object.assign(process.env, {
  SKIP_OPT_SWEEP: "1", WORLDS_DIR: join(root, "worlds"), OPT_DIR: OPT, EIDOVERSE_DIR: join(root, "lib"), JOIN_TOKEN: "door-key",
  AGENT_TOKENS_PATH: tokensPath, SESSIONS_PATH: join(root, "sessions.json"), KTX2_TOKTX: "",
});
const { handleUpload, UPLOADS_PER_MINUTE, uploadBudget } = await import("../../server/upload.ts");
const { hnSessions } = await import("../../server/auth.ts");

// a 2×2 grayscale PNG: the image door stores it as is, with no optimize pass and no build check; `seed` makes other bytes
const pngOf = (seed = 0) => {
  const { PNG } = require("pngjs");
  const p = new PNG({ width: 2, height: 2, colorType: 0, inputColorType: 0, inputHasAlpha: false });
  p.data = Buffer.from([seed & 255, 85, 170, 255]);
  return new Uint8Array(PNG.sync.write(p, { colorType: 0, inputColorType: 0, inputHasAlpha: false }));
};
const png = pngOf(0);
const stored = () => { try { return readdirSync(join(OPT, "store", "images")).filter((f) => f !== "manifest.json").length; } catch { return 0; } };
async function upload(headers: Record<string, string>, address: string, body: Uint8Array = png) {
  const url = new URL("http://x/upload?as=image&name=dot.png");
  const log = console.log; console.log = () => {};   // the door logs each upload: a hundred lines here
  try {
    const r = await handleUpload(new Request(url, { method: "POST", headers, body }), url, { requestIP: () => ({ address }) });
    return { status: r.status, text: await r.text(), retry: r.headers.get("retry-after") };
  } finally { console.log = log; }
}
/** `n` uploads one after another; their statuses, counted. */
async function burst(n: number, headers: Record<string, string>, address: (i: number) => string) {
  const got: Record<number, number> = {};
  for (let i = 0; i < n; i++) { const s = (await upload(headers, address(i))).status; got[s] = (got[s] ?? 0) + 1; }
  return got;
}
const ash = { authorization: "Bearer rate-bearer-ash" }, birch = { authorization: "Bearer rate-bearer-birch" }, key = { authorization: "Bearer door-key" };
const ONE = "198.51.100.7";   // the one address both agents' uploads come from (the agent tool server's)

check("the limit is 30 uploads a minute", UPLOADS_PER_MINUTE === 30, UPLOADS_PER_MINUTE);
// ---- an identity has its own window ----
const first = await burst(UPLOADS_PER_MINUTE, ash, () => ONE);
check("an agent's first 30 uploads in a minute are all taken", first[200] === UPLOADS_PER_MINUTE, first);
const over = await upload(ash, ONE);
check("its 31st is refused 429, saying the limit and when to try again", over.status === 429 && over.text.startsWith("upload rate limit (30 uploads a minute); try again in ") && Number(over.retry) >= 1 && Number(over.retry) <= 60, `${over.status} ${over.text} retry-after=${over.retry}`);
const other = await burst(UPLOADS_PER_MINUTE, birch, () => ONE);
check("another agent, from the same address, has its own 30 (the window is the identity's, not the address's)", other[200] === UPLOADS_PER_MINUTE, other);
const elsewhere = await upload(ash, "203.0.113.50");
check("the refused agent from another address is still refused (its window goes with it)", elsewhere.status === 429, `${elsewhere.status} ${elsewhere.text}`);
// a signed-in person is an identity too
const sid = "b".repeat(64);
hnSessions.set(sid, { sub: "human:discord:7770001", name: "Reader", scopes: ["worlds:join"], exp: Date.now() + 600_000 });
const person = await upload({ cookie: `ew_sess=${sid}`, "sec-fetch-site": "same-origin" }, ONE);
check("a signed-in person, from that same address, is taken: their own window", person.status === 200, `${person.status} ${person.text}`);
// ---- no identity: the address ----
const shared = await burst(UPLOADS_PER_MINUTE + 1, key, () => "198.51.100.8");
check("the door key proves no identity, enrolled or not: its uploads count against their address, 30 taken and the 31st refused", shared[200] === UPLOADS_PER_MINUTE && shared[429] === 1, shared);
const keyElsewhere = await upload(key, "198.51.100.9");
check("...and the same key from another address is taken (that address's own window)", keyElsewhere.status === 200, `${keyElsewhere.status} ${keyElsewhere.text}`);
check("every upload stored the one file its bytes name (content-addressed)", stored() === 1, stored());
// ---- an IPv6 host is its /64: two addresses in one /64 share an address's window ----
const v6 = await burst(UPLOADS_PER_MINUTE, key, (i) => `2001:db8:7:7::${(i + 1).toString(16)}`);
const v6next = await upload(key, "2001:db8:7:7:ffff::1");
check("B1 uploads from one IPv6 /64 count as one address: 30 from thirty of its addresses, then a 31st from another is refused", v6[200] === UPLOADS_PER_MINUTE && v6next.status === 429, { v6, next: v6next.status });
// ---- bytes a day per uploader (UPLOAD_MB_PER_DAY) ----
// (three different pictures: the same bytes again are stored once, and charged once: B4b)
const three = [pngOf(1), pngOf(2), pngOf(3)], threeBytes = three.reduce((n, b) => n + b.length, 0);
{ const was = uploadBudget.perDayBytes; uploadBudget.perDayBytes = threeBytes;
  const elm = { authorization: "Bearer rate-bearer-elm" };
  const day: Record<number, number> = {}; for (const b of three) { const st = (await upload(elm, "192.0.2.80", b)).status; day[st] = (day[st] ?? 0) + 1; }
  const past = await upload(elm, "192.0.2.80", pngOf(4));
  check("B2 an uploader past its bytes for the day is refused 429, saying so", day[200] === 3 && past.status === 429 && /a day/.test(past.text), { day, past });
  const fresh = await upload({ authorization: "Bearer rate-bearer-oak" }, "192.0.2.80");
  check("B2b ...another uploader is not", fresh.status === 200, `${fresh.status} ${fresh.text}`);
  uploadBudget.perDayBytes = was; }
// ---- only what is stored is charged: a refusal, and the same bytes again, are free ----
{ const was = uploadBudget.perDayBytes; uploadBudget.perDayBytes = threeBytes;
  const fir = { authorization: "Bearer rate-bearer-fir" }, yew = { authorization: "Bearer rate-bearer-yew" };
  const junk = new Uint8Array(threeBytes);   // not a picture: refused 415 once read, the whole day's bytes in size
  const refused: number[] = []; for (let i = 0; i < 5; i++) refused.push((await upload(fir, "192.0.2.82", junk)).status);
  const after: number[] = []; for (const b of [pngOf(11), pngOf(12), pngOf(13)]) after.push((await upload(fir, "192.0.2.82", b)).status);
  check("B4 refused uploads (415) are not charged to the day: after five the size of the whole day, the day's pictures still land", refused.every((x) => x === 415) && after.every((x) => x === 200), { refused, after });
  const same: number[] = []; for (let i = 0; i < 10; i++) same.push((await upload(yew, "192.0.2.83", pngOf(21))).status);
  const next: number[] = []; for (const b of [pngOf(22), pngOf(23)]) next.push((await upload(yew, "192.0.2.83", b)).status);
  check("B4b the same picture sent ten times is stored, and charged, once: two more different ones still land", same.every((x) => x === 200) && next.every((x) => x === 200), { same, next });
  uploadBudget.perDayBytes = was; }
// ---- a new uploader's first uploads at once share one day: each is charged (neither charge replaces the other) ----
{ const was = uploadBudget.perDayBytes; const pair = [pngOf(31), pngOf(32)]; uploadBudget.perDayBytes = pair[0].length + pair[1].length;
  const larch = { authorization: "Bearer rate-bearer-larch" };
  const send = (b: Uint8Array) => { const url = new URL("http://x/upload?as=image&name=dot.png");
    return handleUpload(new Request(url, { method: "POST", headers: larch, body: b }), url, { requestIP: () => ({ address: "192.0.2.84" }) }).then((r) => r.status); };
  const log = console.log; console.log = () => {};
  let both: number[], third: number;
  try { both = await Promise.all(pair.map(send)); third = await send(pngOf(33)); } finally { console.log = log; }
  check("B5 two first uploads at once are both charged to the day: a third past the day's bytes is refused", both.every((x) => x === 200) && third === 429, { both, third });
  uploadBudget.perDayBytes = was; }
// ---- the disk's floor (UPLOAD_MIN_FREE_MB) ----
{ const was = uploadBudget.minFreeBytes; uploadBudget.minFreeBytes = Number.MAX_SAFE_INTEGER;
  const r = await upload({ authorization: "Bearer rate-bearer-pine" }, "192.0.2.81");
  check("B3 with less free disk than the floor, an upload is refused 507 before its body is stored", r.status === 507 && /disk/.test(r.text), `${r.status} ${r.text}`);
  // …and the agent's upload tool, meeting that refusal, says nothing was stored (not "whether it was stored isn't known")
  const { HANDLERS } = await import("../../mcpl/tools.ts");
  const srv = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req, s) => handleUpload(req, new URL(req.url), s) });
  try { const ag: any = { httpBase: `http://127.0.0.1:${srv.port}`, readHeaders: { authorization: "Bearer rate-bearer-pine" } };
    const t = ((await HANDLERS.upload(ag, { data: Buffer.from(pngOf(41)).toString("base64"), as: "image" }, {}, "upload")) as any).content?.[0]?.text ?? "";
    check("B3b ...and the upload tool tells the agent it was not stored", /not stored/.test(t) && !/isn't known/.test(t), t); }
  finally { srv.stop(true); }
  uploadBudget.minFreeBytes = was; }
// ...and an upload that states no length (a stream) is held to the floor once its bytes are read: the check before the
// body saw 0 bytes. A 16 MB picture (stored, not deflated: fast to make), the floor set half of it under the free space
{ const was = uploadBudget.minFreeBytes;
  const { PNG } = require("pngjs");
  const p = new PNG({ width: 2048, height: 2048 }); for (let i = 0; i < p.data.length; i++) p.data[i] = (i * 2654435761) >>> 24;
  const big = new Uint8Array(PNG.sync.write(p, { deflateLevel: 0 }));
  const { statfsSync } = await import("node:fs");
  const free = () => { const f = statfsSync(OPT); return Number(f.bavail) * Number(f.bsize); };
  const url = new URL("http://x/upload?as=image&name=big.png"), before = stored();
  const log = console.log; console.log = () => {};
  let status = 0, text = "";
  try { uploadBudget.minFreeBytes = free() - Math.floor(big.length / 2);
    const body = new ReadableStream({ start(c) { c.enqueue(big); c.close(); } });
    const r = await handleUpload(new Request(url, { method: "POST", headers: { authorization: "Bearer rate-bearer-pine" }, body }), url, { requestIP: () => ({ address: "192.0.2.85" }) });
    status = r.status; text = await r.text(); }
  finally { console.log = log; uploadBudget.minFreeBytes = was; }
  check("B3c a streamed upload with no Content-Length that would take the disk under the floor is refused 507 once read, and not stored", status === 507 && /disk/.test(text) && stored() === before, { bytes: big.length, status, text: text.slice(0, 80), stored: stored() - before }); }
const fdNamed = (() => { const fs = require("node:fs"), fd = fs.openSync(OPT, "r"); try { return !!fs.readlinkSync(`/proc/self/fd/${fd}`); } catch { return false; } finally { fs.closeSync(fd); } })();
if (!fdNamed) check("(no /proc to name fds: the G3-088 rows are skipped)", true);
else { const fs = require("node:fs"), real = fs.fsyncSync, synced: string[] = [];
  fs.fsyncSync = (fd: number) => { synced.push(fs.readlinkSync(`/proc/self/fd/${fd}`)); return real(fd); };
  const blob = async (as: string, body: Uint8Array) => { const url = new URL(`http://x/upload?as=${as}&name=g3088`);
    const r = await handleUpload(new Request(url, { method: "POST", headers: key, body }), url, { requestIP: () => ({ address: "198.51.100.88" }) });
    return { status: r.status, body: r.status === 200 ? await r.json() : await r.text() }; };
  const log = console.log; console.log = () => {};
  let img: any, aud: any, hm: any, av1: any, av2: any;
  const glbOf = (tag: string) => { const json = Buffer.from(JSON.stringify({ asset: { version: "2.0", generator: tag } }).padEnd(48, " "));
    const out = Buffer.alloc(20 + json.length); out.writeUInt32LE(0x46546c67, 0); out.writeUInt32LE(2, 4); out.writeUInt32LE(out.length, 8);
    out.writeUInt32LE(json.length, 12); out.writeUInt32LE(0x4e4f534a, 16); json.copy(out, 20); return new Uint8Array(out); };
  try {
    img = await blob("image", pngOf(88));
    aud = await blob("audio", new TextEncoder().encode("ID3 g3088 not really an mp3"));
    hm = await blob("heightmap", pngOf(89));
    av1 = await blob("avatar", glbOf("one"));
    av2 = await blob("avatar", glbOf("two"));
  } finally { console.log = log; fs.fsyncSync = real; }
  const viaTemp = (rel: string) => synced.some((p) => p.includes(rel) && p.endsWith(".tmp"));
  check("G3-088 a new image, sound and heightmap (picture and grid) are each written to a synced temp, then renamed to their name",
    img.status === 200 && aud.status === 200 && hm.status === 200
    && viaTemp(img.body.path) && viaTemp(aud.body.path) && viaTemp(hm.body.png) && viaTemp(hm.body.grid), { img, aud, hm, synced });
  const avatar = join(OPT, "eidoverse/assets/vrms/g3088.vrm");
  check("G3-088 an avatar uploaded over one of the same name is written to a synced temp and renamed, never written in place",
    av1.status === 200 && av2.status === 200 && synced.filter((p) => p.startsWith(`${avatar}.`) && p.endsWith(".tmp")).length === 2
    && !synced.includes(avatar) && require("node:fs").readFileSync(avatar, "utf8").includes('"two"'), { av1, av2, synced });
  check("G3-088 …and the store directories made for the first sound and heightmap are named durably: store/ is synced",
    synced.includes(join(OPT, "store")), synced);
  // a tripo rig (no VRM extension, its Hip/L_Thigh/L_Upperarm nodes) goes to the import tool; a stand-in writes its .vrm
  const vrms = join(OPT, "eidoverse/assets/vrms"), made = join(OPT, "tripo2.vrm"), dest = join(vrms, "tripo2.vrm");
  const json = Buffer.from(JSON.stringify({ asset: { version: "2.0" }, nodes: [{ name: "Hip" }, { name: "L_Thigh" }, { name: "L_Upperarm" }] }).padEnd(96, " "));
  const tripo = Buffer.alloc(20 + json.length); tripo.writeUInt32LE(0x46546c67, 0); tripo.writeUInt32LE(2, 4); tripo.writeUInt32LE(tripo.length, 8);
  tripo.writeUInt32LE(json.length, 12); tripo.writeUInt32LE(0x4e4f534a, 16); json.copy(tripo, 20);
  const spawn = Bun.spawn, seen: { path: string; landed: boolean }[] = [];
  (Bun as any).spawn = () => { fs.writeFileSync(made, "a converted vrm");
    return { exited: Promise.resolve(0), stdout: new Response("").body, stderr: new Response("").body, kill() {} }; };
  fs.fsyncSync = (fd: number) => { seen.push({ path: fs.readlinkSync(`/proc/self/fd/${fd}`), landed: fs.existsSync(dest) }); return real(fd); };
  let tr: any;
  console.log = () => {};
  try { const url = new URL("http://x/upload?as=avatar&name=tripo2");
    const r = await handleUpload(new Request(url, { method: "POST", headers: key, body: new Uint8Array(tripo) }), url, { requestIP: () => ({ address: "198.51.100.87" }) });
    tr = { status: r.status, body: await r.text() };
  } finally { console.log = log; fs.fsyncSync = real; (Bun as any).spawn = spawn; }
  check("#426 R2-4 a tripo import's converted avatar is synced before its rename and its directory after, as an uploaded one is",
    tr.status === 200 && fs.existsSync(dest) && seen.some((s) => s.path === made && !s.landed) && seen.some((s) => s.path === vrms && s.landed), { tr, seen });
}
{ const first = await upload(key, "198.51.100.89", pngOf(90)), path = first.status === 200 ? JSON.parse(first.text).path : "";
  const file = join(OPT, path), past = new Date(Date.UTC(2020, 0, 1));
  if (path) utimesSync(file, past, past);
  const again = await upload(key, "198.51.100.89", pngOf(90));
  check("G3-088 an image already stored isn't written again: its file keeps its old mtime", first.status === 200 && again.status === 200
    && JSON.parse(again.text).path === path && statSync(file).mtimeMs === past.getTime(), { first: first.status, again: again.status, mtime: path && statSync(file).mtimeMs }); }
S.done();
