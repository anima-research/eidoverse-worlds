// gate: lane=core
// test/protocol/say-lang-test.ts — C-0b: optional BCP 47 `lang` on `say` body (absent = unknown, never English).
//   usage: bun test/protocol/say-lang-test.ts
import { suite } from "../gate/suite.ts";
import { openLive } from "../../server/live-host.ts";
import { request } from "../../shared/protocol/authority.js";
import { clientSnapshotOf, langOf, makeReplica } from "../../shared/protocol/replica.js";
import { hear } from "../../shared/chat-window.js";
import { viewState } from "../../shared/protocol/view.js";
import { scratch } from "../gate/common.ts";

const S = suite("say-lang");
const dir = scratch("say-lang");
const w = openLive(dir, "say-lang-world");
const r0 = request(w, "u-alice", "create-world", { title: "Lang Test" });
if (!r0.ok) throw new Error(`create-world failed: ${JSON.stringify(r0)}`);

const rep = makeReplica();
rep.adopt({ ...clientSnapshotOf(w), names: { "u-alice": "alice" } });

// Row 1: valid BCP 47 lang preserved on signed log entry, live replica, and late-joiner recentChat; absent = unknown (never "en")
{
  const tags = ["ja", "pt-BR", "zh-Hans", "sr-Latn-RS", "es-419"];
  const gotLog: (string | undefined)[] = [];
  const gotRep: (string | undefined)[] = [];
  const chatBuf: { recentChat?: any[]; chatTotal?: number } = {};
  for (const lang of tags) {
    const r = request(w, "u-alice", "say", { text: `hello (${lang})`, lang });
    if (!r.ok) { gotLog.push(`ERR:${r.refused?.code}`); continue; }
    const entry = w.entries[r.seq];
    gotLog.push(entry?.body?.lang);
    const ing = rep.ingest([entry], r.seq, { "u-alice": "alice" });
    gotRep.push(ing.says[0]?.lang);
    hear(chatBuf, { actor: "alice", text: entry.body.text, ts: entry.ts, seq: entry.seq, ...langOf(entry.body) });
  }
  const plain = request(w, "u-alice", "say", { text: "no lang here" });
  const plainEntry = plain.ok ? w.entries[plain.seq] : null;
  const plainIng = plainEntry ? rep.ingest([plainEntry], plain.seq, { "u-alice": "alice" }) : null;
  if (plainEntry) hear(chatBuf, { actor: "alice", text: plainEntry.body.text, ts: plainEntry.ts, seq: plainEntry.seq, ...langOf(plainEntry.body) });
  const lateView = viewState(w.state(), { recentChat: chatBuf.recentChat, chatTotal: chatBuf.chatTotal });
  const gotRecent = lateView.recentChat.slice(0, tags.length).map((m: any) => m.lang);
  const plainHasLang = plainEntry ? ("lang" in plainEntry.body) : true;
  const plainRepHasLang = plainIng?.says[0] ? ("lang" in plainIng.says[0]) : true;
  const plainRecentHasLang = lateView.recentChat[tags.length] ? ("lang" in lateView.recentChat[tags.length]) : true;

  S.check("say preserves valid BCP 47 lang on the signed log entry, live replica, and late-joiner recentChat, and omits it when unset (absent = unknown, never 'en')",
    JSON.stringify(gotLog) === JSON.stringify(tags)
      && JSON.stringify(gotRep) === JSON.stringify(tags)
      && JSON.stringify(gotRecent) === JSON.stringify(tags)
      && plain.ok && !plainHasLang && !plainRepHasLang && !plainRecentHasLang,
    JSON.stringify({ gotLog, gotRep, gotRecent, plainOk: plain.ok, plainHasLang, plainRepHasLang, plainRecentHasLang }));
}

// Row 2: invalid lang values refuse with code "shape"
{
  const bad: unknown[] = ["", "en_US", "english", "123", "en-", "-en", "en--US", "a", "a".repeat(36), 42, true, null, {}];
  const results = bad.map((lang) => {
    const r = request(w, "u-alice", "say", { text: "bad", lang });
    return { lang, ok: r.ok, code: r.refused?.code };
  });
  S.check("invalid say.lang values refuse with code 'shape'",
    results.every((x) => !x.ok && x.code === "shape"),
    JSON.stringify(results.filter((x) => x.ok || x.code !== "shape")));
}

S.done();
