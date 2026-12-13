export const ATTENTION_COOLDOWN_MS = 3000;
const UTTERANCE_LIMIT = 1024;

export function createAttentionGate({ me, scope, mentions, now = () => performance.now(), play = () => true }) {
  let context, highSeq = -1, last = -Infinity;
  const utterances = new Map();
  const sessions = new Map();
  function forget(actor) {
    sessions.delete(actor);
    for (const [key, who] of utterances) if (who === actor) utterances.delete(key);
  }
  function participant({ id, session } = {}, arrived = true) {
    sync();
    if (!id) return;
    if (typeof session === 'string' ? sessions.get(id) !== session : arrived) forget(id);
    if (typeof session === 'string' || !sessions.has(id)) sessions.set(id, session);
  }
  function sync() {
    const next = JSON.stringify([scope(), me()]);
    if (next !== context) {
      context = next; highSeq = -1; last = -Infinity; utterances.clear(); sessions.clear();
    }
  }
  function admit() {
    const at = now();
    if (at - last < ATTENTION_COOLDOWN_MS) return false;
    if (play() !== true) return false;
    last = at;
    return true;
  }
  return {
    participant,
    roster(people) {
      sync();
      for (const person of people) participant(person, false);
    },
    say(entry) {
      sync();
      if (entry?.verb !== 'say' || entry.replay) return false;
      if (!Number.isSafeInteger(entry.seq) || entry.seq <= highSeq) return false;
      highSeq = entry.seq;
      const { actor, args = {} } = entry;
      if (!actor || actor === '*' || actor === me() || !mentions(args.text)) return false;
      if (args.spoken === true && Number.isSafeInteger(args.utt)) {
        const key = JSON.stringify([actor, args.utt]);
        if (utterances.has(key)) return false;
        utterances.set(key, actor);
        if (utterances.size > UTTERANCE_LIMIT) utterances.delete(utterances.keys().next().value);
      }
      return admit();
    },
  };
}
