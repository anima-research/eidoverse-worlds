import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { writePrivate } from "./fs-util.ts";
import { WORLDS_DIR } from "./config.ts";
import { directoryFor } from "./directory.ts";
import { isOperator, OPERATORS } from "./operators.ts";
import { nameShown } from "../shared/protocol/names.js";
import { WARN_POWERS } from "../shared/protocol/roles.js";
import { REPORT_REASONS, REPORT_LINES, REPORT_WORDS, REPORT_PICTURE_BYTES } from "../shared/reports.js";
import { worlds, type Client, type World } from "./world.ts";
import { sniffImage } from "./upload.ts";
type Any = any;

/** What a reader is given, and what the reporter is shown before it is sent (a `dry` report): the same object. */
export type ReportView = { id: string; ts: number; world: string; by: { id: string; name: string; guest?: true }; who: { id: string; name: string };
  reason: string; words?: string; /** the attached picture's size in bytes */ picture?: number; lines: { seq: number; ts: number; by?: string; name: string; text: string }[] };
/** `rank`: the reported person's when it was sent; `forOperator`: it is for the operator too, being about someone who
 *  moderates here or something illegal, or nobody in that world could read it;
 *  `addr`: a guest reporter's hashed address, for the daily limit. */
type Rec = ReportView & { rank: number; forOperator: boolean; addr?: string; closed?: { by: string; ts: number }; told?: true };

const DAY_MS = 24 * 3600 * 1000, KEEP_CLOSED_MS = 90 * DAY_MS;
export const FILE_MAX = 16_000_000, PICTURES_MAX = 400_000_000, LINE_MAX = 500;
export const PER_DAY = { account: 10, address: 3, guestsInWorld: 20 };
const refuse = (code: string, reason: string, fix: string) => ({ ok: false, refused: { code, reason, fix } });

/** The reports, kept in one private file, and each picture in one of its own beside it (`<file>.pictures/<report id>`), which goes when its report does. Every limit is counted from the reports themselves, so a restart doesn't reset one. */
export class Reports {
  private recs: Rec[] = [];
  private unreadable: string | null = null;
  constructor(private file: string, private now: () => number = Date.now, private max = FILE_MAX, private maxPictures = PICTURES_MAX) {
    try { if (existsSync(file)) { const j = JSON.parse(readFileSync(file, "utf8")); if (!Array.isArray(j?.reports)) throw new Error("not a list of reports"); this.recs = j.reports; } }
    catch (e) { this.unreadable = String((e as Any)?.message ?? e); console.log(`[reports] WARNING ${file} couldn't be read (${this.unreadable}); it is kept as it was, and reports are off until it is fixed and the server restarted`); return; }
    this.sweep();
  }
  private pictureFile(id: string) { return join(`${this.file}.pictures`, id); }
  /** Removes every picture whose report isn't kept. */
  private sweep() {
    const dir = `${this.file}.pictures`, keep = new Set(this.recs.map((r) => r.id));
    try { if (existsSync(dir)) for (const f of readdirSync(dir)) if (!keep.has(f)) rmSync(join(dir, f), { force: true }); }
    catch (e) { console.log(`[reports] an old picture couldn't be removed; tried again at the next start: ${e}`); }
  }
  picture(r: Rec): Uint8Array | null { try { return r.picture ? readFileSync(this.pictureFile(r.id)) : null; } catch { return null; } }
  /** Keeps the file under FILE_MAX: closed ones go after 90 days, or sooner (oldest first) when room is needed. An open one never goes. Returns why it wasn't saved, else null. */
  private save(next: Rec[]): string | null {
    if (this.unreadable) return "this server can't read its reports file right now";
    let keep = next.filter((r) => !r.closed || this.now() - r.closed.ts < KEEP_CLOSED_MS);
    let total = sizeOf(keep);
    for (const r of keep.filter((x) => x.closed)) { if (total <= this.max) break; keep = keep.filter((x) => x !== r); total -= sizeOf([r]); }
    if (total > this.max) return "this server holds as many reports as it can";
    try { writePrivate(this.file, JSON.stringify({ v: 1, reports: keep })); } catch (e) { console.log(`[reports] save failed: ${e}`); return "this server couldn't save it"; }
    const gone = this.recs.some((r) => r.picture && !keep.some((k) => k.id === r.id));
    this.recs = keep;
    if (gone) this.sweep();
    return null;
  }
  /** Why this reporter must wait, or null. A guest is counted by address, and all guests in a world together: a new guest is a new identity. */
  limited(by: string, guest: boolean, addr: string | null, world: string): string | null {
    const today = this.recs.filter((r) => this.now() - r.ts < DAY_MS), n = (f: (r: Rec) => boolean) => today.filter(f).length;
    if (!guest) return n((r) => r.by.id === by) >= PER_DAY.account ? `you have sent ${PER_DAY.account} reports in a day` : null;
    if (n((r) => r.by.id === by || (!!addr && r.addr === addr)) >= PER_DAY.address) return `${PER_DAY.address} reports have come from your connection in a day`;
    if (sizeOf(this.recs.filter((r) => r.by.guest && !r.closed)) > this.max / 2) return "this server holds as many reports from guests as it can";
    return n((r) => !!r.by.guest && r.world === world) >= PER_DAY.guestsInWorld ? "guests have sent as many reports in this world today as it takes" : null;
  }
  send(rec: Rec, dry: boolean, to: Any = undefined, picture: Uint8Array | null = null) {
    if (picture) {
      const held = this.recs.reduce((n, r) => n + (rec.by.guest && !r.by.guest ? 0 : r.picture ?? 0), 0);
      if (held + picture.length > (rec.by.guest ? this.maxPictures / 2 : this.maxPictures)) return refuse("unavailable", "this server holds as many report pictures as it can, so the report wasn't sent", "send it without the picture");
      rec = { ...rec, picture: picture.length };
      if (!dry) try { mkdirSync(`${this.file}.pictures`, { recursive: true, mode: 0o700 }); writePrivate(this.pictureFile(rec.id), picture); }
        catch (e) { console.log(`[reports] picture not saved: ${e}`); return refuse("unavailable", "this server couldn't save the picture, so the report wasn't sent", "send it without the picture"); }
    }
    if (!dry) { const why = this.save([...this.recs, rec]); if (why && picture) rmSync(this.pictureFile(rec.id), { force: true }); if (why) return refuse("unavailable", `${why}, so the report wasn't sent`, "contact whoever runs this server"); }
    return { ok: true, ...(dry ? { dry: true } : {}), ...(to ? { to } : {}), report: view(rec) };
  }
  /** Those `mayRead` lets through, open ones first, newest first. */
  list(mayRead: (r: Rec) => boolean) { return this.recs.filter(mayRead).sort((a, b) => Number(!!a.closed) - Number(!!b.closed) || b.ts - a.ts); }
  /** Close one the caller may read; one they may not is answered like one that doesn't exist. */
  close(id: string, by: string, mayRead: (r: Rec) => boolean): Rec | string {
    const r = this.recs.find((x) => x.id === id && mayRead(x)); if (!r) return "there is no such report";
    if (r.closed) return "it is closed already";
    const done = { ...r, closed: { by, ts: this.now() } };
    return this.save(this.recs.map((x) => (x === r ? done : x))) ?? done;
  }
  /** Closed reports by this person they haven't been told of; `saw` marks them told. */
  untold(by: string) { return this.recs.filter((r) => r.by.id === by && r.closed && !r.told); }
  saw(rs: Rec[]) { if (rs.length) this.save(this.recs.map((r) => (rs.includes(r) ? { ...r, told: true as const } : r))); }
}
const sizeOf = (rs: Rec[]) => rs.reduce((n, r) => n + Buffer.byteLength(JSON.stringify(r)) + 1, 0);
const view = ({ rank: _r, forOperator: _f, addr: _a, told: _t, ...v }: Rec): ReportView => v;
const store = new Reports(join(WORLDS_DIR, ".reports.json"));

const moderates = (w: World, id: string) => WARN_POWERS.some((k: string) => w.log.rightsOf(id).permissions.includes(k));
/** Who may read a report: the operator, one that is for them; and in its world, someone who may mute, kick or ban and outranks
 *  the reported person, both as they were and as they are. Never the person it is about. */
function mayRead(w: World, { actorId: me, account }: Pick<Client, "actorId" | "account">) {
  const op = isOperator(account), mod = !!me && moderates(w, me), rank = me ? w.log.rightsOf(me).rank : 0;
  return (r: Pick<Rec, "who" | "world" | "rank" | "forOperator">) => r.who.id !== me && ((op && r.forOperator) || (mod && r.world === w.name && rank > Math.max(r.rank, w.log.rightsOf(r.who.id).rank)));
}
/** Tell everyone in `w` who may read reports how many are open, when that changed. */
export function tellReports(w: World, clients: Iterable<Client> = w.clients) {
  for (const c of clients) {
    if (c.spectator || (c.surface ?? "world") !== "world" || !c.actorId) continue;
    const may = mayRead(w, c), n = isOperator(c.account) || moderates(w, c.actorId) ? store.list((r) => !r.closed && may(r)).length : null;
    if (n === (c.reportsTold ?? null)) continue;
    c.reportsTold = n; try { c.ws.send(JSON.stringify({ type: "reports-open", n })); } catch { }
  }
}
const tellAll = () => { for (const w of worlds.values()) if (w.log) tellReports(w); };
const lookedAt = (r: Rec) => `Your report about ${nameShown(r.who.name)} has been looked at.`;
/** On a join: what a reporter hasn't been told, and a moderator's count. */
export function reportsAtJoin(w: World, c: Client) {
  if (c.actorId && !c.spectator) { const rs = store.untold(c.actorId); for (const r of rs) c.ws.send(JSON.stringify({ type: "notice", text: lookedAt(r) })); store.saw(rs); }
  c.reportsTold = null; tellReports(w, [c]);
}

/** The says of `seqs` this person could read here (their arrival floor, their hearing, their sight), from the log itself; or the last REPORT_LINES. */
function linesFor(c: Client, w: World, chat: true | number[]) {
  const read = (o: Any) => w.readHistory({ ...o, floor: w.sayFloorFor(c), actor: c.actorId ?? null }).entries;
  const got = chat === true ? read({ limit: REPORT_LINES }) : chat.flatMap((s) => read({ after: s - 1, before: s + 1, limit: 1 }));
  return w.sight.chatFor(c, got).map((e: Any) => ({ seq: e.seq, ts: e.ts, ...(e.by ? { by: e.by } : {}), name: e.actor, text: e.args.text.length > LINE_MAX ? `${e.args.text.slice(0, LINE_MAX)}…` : e.args.text }));
}

/** The verbs a request may carry that aren't the authority's: nothing of them enters a world's log. */
export const REPORT_VERBS: Record<string, (c: Client, w: World, args: Any) => Any> = {
  report(c, w, args) {
    const me = c.actorId!, who = String(args.who ?? ""), dir = directoryFor(WORLDS_DIR);
    const here = [...w.clients].find((o) => o.actorId === who && !o.spectator);
    if (!here && !w.log.knownIds().has(who)) return refuse("shape", "report {who}: nobody by that identity has been in this world", "whois {name} gives an identity");
    if (who === me) return refuse("shape", "that's you", "report someone else, or talk to a moderator");
    if (!REPORT_REASONS.includes(args.reason)) return refuse("shape", `report {reason} is one of ${REPORT_REASONS.join(", ")}`, "pick the closest; words says the rest");
    if (args.words !== undefined && (typeof args.words !== "string" || args.words.length > REPORT_WORDS)) return refuse("shape", `report {words} is text of at most ${REPORT_WORDS} characters`, "shorten it");
    const chat = args.chat ?? [];
    if (chat !== true && !(Array.isArray(chat) && chat.length <= REPORT_LINES && chat.every((s: unknown) => Number.isSafeInteger(s) && (s as number) >= 0))) return refuse("shape", `report {chat} is true (the last ${REPORT_LINES} lines you could read), or at most ${REPORT_LINES} line numbers`, "send dry: true to see what would go");
    let picture: Buffer | null = null;
    if (args.picture !== undefined) {
      if (typeof args.picture === "string" && args.picture.length <= Math.ceil(REPORT_PICTURE_BYTES / 3) * 4) picture = Buffer.from(args.picture, "base64");
      if (!picture || !sniffImage(picture)) return refuse("shape", `report {picture} is a PNG, JPEG or WebP image of at most ${REPORT_PICTURE_BYTES / 1e6} MB, as base64`, "send a smaller one, or leave it out");
    }
    const guest = !!c.anonymous, addr = guest ? c.addrBucket ?? null : null, no = store.limited(me, guest, addr, w.name);
    if (no) return refuse("rate", no, "try again tomorrow; in danger, contact whoever runs this server");
    const words = args.words?.trim(), about = { world: w.name, who: { id: who, name: here?.id ?? dir.nameOf(who) ?? who }, rank: w.log.rightsOf(who).rank, forOperator: false };
    const moderators = Object.keys(w.log.live.state().entities?.["@world"]?.c ?? {}).some((k) => k.startsWith("roles:") && mayRead(w, { actorId: k.slice(6) })(about));
    about.forOperator = args.reason === "illegal" || moderates(w, who) || !moderators;
    const operator = [...OPERATORS].some((account) => mayRead(w, { account, actorId: dir.idOfSub(account) ?? "" })(about));
    if (!moderators && !operator) return refuse("no-reader", "nobody could read this report: no moderator here ranks above them, and this server has no operator who isn't them", "contact whoever runs this server");
    const r = store.send({ id: randomUUID(), ts: Date.now(), ...about, by: { id: me, name: c.id, ...(guest ? { guest: true as const } : {}) },
      reason: args.reason, ...(words ? { words } : {}), lines: linesFor(c, w, chat === true ? true : [...new Set(chat as number[])]), ...(addr ? { addr } : {}) }, args.dry === true, { moderators, operator }, picture);
    if (r.ok && !args.dry) tellAll();
    return r;
  },
  reports(c, w) { return { ok: true, reports: store.list(mayRead(w, c)).slice(0, 100).map(view) }; },
  "report-picture"(c, w, args) {
    const r = store.list(mayRead(w, c)).find((x) => x.id === args.id), b = r && store.picture(r);
    return b ? { ok: true, picture: { type: `image/${sniffImage(b)!.replace("jpg", "jpeg")}`, data: Buffer.from(b).toString("base64") } } : refuse("not-found", "there is no such picture", "reports lists those you may read; picture is its size");
  },
  "close-report"(c, w, args) {
    const r = store.close(String(args.id ?? ""), c.id, mayRead(w, c));
    if (typeof r === "string") return refuse("not-found", r, "reports lists those you may read");
    const theirs = [...w.clients].filter((o) => o.actorId === r.by.id && !o.spectator);
    for (const o of theirs) try { o.ws.send(JSON.stringify({ type: "notice", text: lookedAt(r) })); } catch { }
    if (theirs.length) store.saw([r]);
    tellAll();
    return { ok: true, report: view(r) };
  },
};
