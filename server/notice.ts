import { addressOf } from "./client-address.ts";
import { ipBucketKey } from "./client-log.ts";
import { REPORT_EMAIL } from "./config.ts";
import { OPERATORS } from "./operators.ts";
import { esc, page } from "./page.ts";
import { windowLimiter } from "./rate-window.ts";
import { clean, formOffUntil, noticeByNumber, noticesFull, sendNotice, NOTICE_LIMITS, type Notice } from "./reports.ts";
import { readCapped } from "./request-body.ts";
import { GOOD_FAITH_WORDS, NOTICE_HOURS, NOTICE_WORDS } from "../shared/reports.js";

type Srv = Parameters<typeof addressOf>[1];
type Field = keyof typeof NOTICE_LIMITS;
type Said = Partial<Record<"kind" | "number" | "goodFaith" | Field, string>>;
const TITLE = "Tell the people who run this server";
/** Far more than the form's boxes hold, so that what is too long for a box still comes back in it. */
const BODY_BYTES = 256 * 1024;
/** A minute's tries for one address: sending, and looking up a number, which can't hold up sending. None for everybody together: whoever used that up would close the form for the rest. */
const sends = windowLimiter(10, 0), lookups = windowLimiter(20, 0);
/** Why nothing can be sent here now and, on a line of its own, what to do instead; or "" while the form takes notices. */
function shut(full = noticesFull()) {
  const why = !OPERATORS.size ? "This server has no operator yet, so nobody could read what you write here." : formOffUntil() ? "This form is off for now." : full ? "This server holds as many open notices as it can." : "";
  return why && REPORT_EMAIL ? `${why}\nPlease write to ${REPORT_EMAIL}. Say what it is and where to find it (a link, or the world and what it's near). Please also say whether it's you or somebody you act for, and how to reach you. Don't send the picture.` : why;
}
/** Text for HTML, with the operator's address as a link. */
const linked = (s: string) => REPORT_EMAIL ? esc(s).replaceAll(REPORT_EMAIL, `<a href="mailto:${REPORT_EMAIL}">${REPORT_EMAIL}</a>`) : esc(s);
/** What went wrong stands out; what to do about it reads as the rest does. */
const wrongly = (s: string, role = "") => { const [why, ...how] = s.split("\n"); return `<p class="bad"${role}>${linked(why)}</p>${how.map((h) => `<p>${linked(h)}</p>`).join("")}`; };
/** What somebody typed into a form that then couldn't take it, to copy. */
const typed = (said: Said) => !said.where && !said.words ? "" : `<label for="typed">What you wrote, to copy</label><textarea id="typed" rows="8" readonly>
${esc([Object.entries(NOTICE_WORDS).find(([k]) => k === said.kind)?.[1], said.goodFaith && GOOD_FAITH_WORDS, said.where, said.words, said.name, said.contact].filter(Boolean).join("\n"))}</textarea>`;
const LABELS: Record<Field, string> = { where: "Where is it?", words: "What should they know?", name: "Your name (optional)", contact: "How to reach you (optional)" };

// The form posts to an address of its own (?send, ?number): a failed send to the page's own address would take its place in the
// browser's history, and Back would then miss the form and what was typed. A page with a form may be kept by the browser (no
// `no-store`), for the same reason: https pages with it come back empty.
function form(said: Said = {}, wrong = "", status = 200, headers: Record<string, string> = {}) {
  const box = (id: Field) => `type="text" id="${id}" name="${id}" maxlength="${NOTICE_LIMITS[id]}" value="${esc(said[id])}"`, label = (id: Field) => `<label for="${id}">${LABELS[id]}</label>`;
  const off = shut();
  return page(TITLE, `<p>For anybody, also if you've never been here. A picture of you is on a wall in one of these worlds, for example, or somebody is using your work. <a href="#number">I have a number already</a></p>
${wrong ? wrongly(wrong, ' role="alert"') : ""}${off ? `${wrong.includes(off) ? "" : wrongly(off)}${typed(said)}` : `<form method="post" action="/report?send">
<fieldset><legend>What is it about?</legend>${Object.entries(NOTICE_WORDS).map(([k, w]) => `<label><input type="radio" name="kind" value="${k}" required${said.kind === k ? " checked" : ""}><span>${esc(w)}</span></label>`).join("")}
<div class="faith"><label><input type="checkbox" name="goodFaith" value="true"${said.goodFaith ? " checked" : ""}><span>${GOOD_FAITH_WORDS}</span></label><p class="dim">You don't have to tick this, and we pass it on either way. If you do, and you give your name and a way to reach you, US and UK law may give them 48 hours to act.</p></div></fieldset>
${label("where")}<p class="dim">A link, or the world and what it's near. “I don't know” is fine.</p><input ${box("where")} required>
${label("words")}<p class="dim">Don't send the picture. Say: “This is me and I didn't agree.” A name and a way to reach you help, but you can leave them out.</p><textarea id="words" name="words" maxlength="${NOTICE_LIMITS.words}" rows="3">
${esc(said.words)}</textarea>
<div class="two"><div>${label("name")}<input ${box("name")}></div><div>${label("contact")}<input ${box("contact")}></div></div>
<button>Send</button></form>
<p>We ask them to look within ${NOTICE_HOURS} hours. A person has to do it, so we can't promise.${REPORT_EMAIL ? linked(` You can also write to ${REPORT_EMAIL}.`) : ""}</p>
<p class="dim">The server keeps what you write until 90 days after they close it. If nobody closes it, it stays. It also keeps your internet address in a scrambled form. Whoever runs the server could still work the address out.</p>`}
${off && !REPORT_EMAIL ? "" : `<p>Everybody who runs this server can read ${off ? "that mail" : "this"}. If it's about one of them, tell the police, a hotline or the company that hosts the server instead.</p>`}
<p>If a child is being hurt, please also tell the police or a hotline. In the US that's <a href="https://report.cybertip.org/" rel="noopener noreferrer">report.cybertip.org</a>.</p>
<h2>I have a number already</h2><form method="post" action="/report?number"><label for="number">Your number</label><input type="text" id="number" name="number" maxlength="40" autocomplete="off" required><button>See the answer</button></form>`, status, { "cache-control": "private, no-cache", ...headers });
}
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const stands = (n: Notice) => n.closed ? `<p>They closed it on ${day(n.closed.at)}.</p>${n.closed.answer ? `<h2>Their answer</h2><p>${esc(n.closed.answer)}</p>` : "<p>They didn't write an answer. If it's still there, please write again.</p>"}`
  : `<p>Nobody has answered yet. We asked them to look by ${day(n.askedBy)}.${Date.parse(n.askedBy) < Date.now() ? " That day has passed. You can write again." : ""}</p>`;

/** Sent by another website, as the browser says. An Origin isn't compared: behind a proxy that doesn't pass Host on, that would refuse a real person for good. */
const foreign = (req: Request) => ["cross-site", "same-site"].includes(req.headers.get("sec-fetch-site") ?? "");

export const noticePage = () => form();
/** POST /report, from the form or as JSON {kind, where, words?, name?, contact?, goodFaith?} or {number}: answered the way it was asked. */
export async function noticePost(req: Request, srv: Srv): Promise<Response> {
  const json = (req.headers.get("content-type") ?? "").includes("json"), quiet = { "cache-control": "no-store" };
  let said: Said = {};
  const no = (code: number, why: string, headers: Record<string, string> = {}) => { if (!why.includes(REPORT_EMAIL)) why += ` You can also write to ${REPORT_EMAIL}.`; return json ? Response.json({ ok: false, error: why.replace("\n", " ") }, { status: code, headers: { ...quiet, ...headers } }) : form(said, why, code, headers); };
  try {
    const body = await readCapped(req, BODY_BYTES);
    if (body === null) return no(413, "That's too long, so it wasn't sent. Go back, and what you wrote is still there.");
    const raw = json ? JSON.parse(body) : Object.fromEntries(new URLSearchParams(body));
    for (const k of ["kind", "number", "where", "words", "name", "contact"] as const) if (typeof raw?.[k] === "string") said[k] = clean(raw[k], k === "words");
    if (String(raw?.goodFaith) === "true" && said.kind === "intimate") said.goodFaith = "true";
  } catch { return no(400, "That couldn't be read, so nothing was sent."); }
  if (foreign(req)) return no(403, "This came from another website, so it wasn't sent yet. If you wrote it, press Send here.");
  const address = ipBucketKey(addressOf(req, srv)), g = (said.number === undefined ? sends : lookups).grant(address);
  if (!g.ok) return no(429, `Too many tries from your connection, so nothing was sent. Please try again in ${g.retryAfter} seconds.`, { "retry-after": String(g.retryAfter) });
  if (said.number !== undefined) {
    const n = noticeByNumber(said.number);
    if (!n) return no(404, "There's nothing here with that number. Closed ones are removed after 90 days.");
    return json ? Response.json({ ok: true, ...n }, { headers: quiet }) : page(n.number, `${stands(n)}<p><a href="/report">Write something else</a></p>`);
  }
  if (shut(false)) return no(503, `Nothing was sent. ${shut(false)}`);   // full: sendNotice says so, after a page loaded again has had its number
  if (!Object.hasOwn(NOTICE_WORDS, said.kind ?? "")) return no(400, `Please choose what it's about, then send it again.${json ? ` "kind" is one of ${Object.keys(NOTICE_WORDS).join(", ")}.` : ""}`);
  if (!said.where) return no(400, "Please say where it is, then send it again. “I don't know” is fine.");
  for (const k of Object.keys(NOTICE_LIMITS) as Field[]) { const n = said[k]?.length ?? 0; if (n > NOTICE_LIMITS[k]) return no(400, `“${LABELS[k]}” is too long, so nothing was sent: it has ${n} characters, and ${NOTICE_LIMITS[k]} fit.`); }
  const r = sendNotice({ kind: said.kind!, where: said.where, words: said.words, name: said.name, contact: said.contact, goodFaith: !!said.goodFaith }, address);
  if (!r.ok) return no(r.status, r.why);
  return json ? Response.json({ ok: true, ...r.notice }, { headers: quiet })
    : page("Sent", `<p>Your number is</p><p class="number">${r.notice.number}</p><p>Take a screenshot, or write it down. It's how you read their answer, on this same page.</p>${stands(r.notice)}<p>Is this a shared computer? Close this window when you have your number.</p><p><a href="/report">Back to the form</a></p>`);
}
