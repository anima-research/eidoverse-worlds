// client/lib/ui/chat-log-store.js — client-held personal chat transcript (#546, Model A).
// Stores ONLY says actually delivered to this client, keyed by (worldId, actorId, seq) so:
//   - returning to a world keeps what you were present to hear across reloads, travels, and restarts,
//   - speech from before your first visit or while you were absent stays unseen (#67 privacy),
//   - world resets/forks (new genesis worldId) and distinct accounts (actorId) never collide.

export const DB_NAME = 'ew-chat-log';
export const DB_VERSION = 2;
export const STORE_NAME = 'entries';
export const MAX_LOCAL_ENTRIES = 2000;

const validKey = (worldId, actorId) =>
  typeof worldId === 'string' && worldId.length > 0 && typeof actorId === 'string' && actorId.length > 0;

function normalizeEntry(worldId, actorId, e) {
  if (!validKey(worldId, actorId) || !e || typeof e !== 'object') return null;
  const seq = Number(e.seq);
  if (!Number.isSafeInteger(seq) || seq < 0) return null;
  const actor = String(e.actor ?? '');
  if (!actor || actor === '*') return null;
  const text = String(e.text ?? '');
  const ts = typeof e.ts === 'number' && Number.isFinite(e.ts) ? e.ts : Date.now();
  const out = { worldId, actorId, seq, ts, actor, text };
  if (typeof e.lang === 'string' && e.lang) out.lang = e.lang;
  if (e.spoken === true && Number.isSafeInteger(e.utt) && e.utt >= 0) {
    out.spoken = true;
    out.utt = e.utt;
    if (typeof e.t0 === 'number' && Number.isFinite(e.t0)) out.t0 = e.t0;
  }
  return out;
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('idb transaction error'));
    tx.onabort = () => reject(tx.error ?? new Error('idb transaction aborted'));
  });
}

/** IndexedDB-backed store; fails soft to no-op if IndexedDB is absent or blocked (private mode, headless stubs). */
export function createChatLogStore(idb = globalThis.indexedDB, { maxPerBucket = MAX_LOCAL_ENTRIES, keyRange = null } = {}) {
  let dbPromise = null;
  let disabled = !idb || typeof idb.open !== 'function';
  let writesSinceTrim = 0;

  const getKeyRange = () => keyRange ?? globalThis.IDBKeyRange ?? null;

  function openDb() {
    if (disabled) return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    const p = new Promise((resolve) => {
      try {
        const req = idb.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (ev) => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: ['worldId', 'actorId', 'seq'] });
          } else if ((ev?.oldVersion ?? 0) < 2 && req.transaction) {
            const store = req.transaction.objectStore(STORE_NAME);
            const getAll = store.getAll();
            getAll.onsuccess = () => {
              const rows = Array.isArray(getAll.result) ? getAll.result : [];
              store.clear();
              for (const r of rows) {
                if (!r || !Number.isSafeInteger(r.seq) || r.seq < 0) continue;
                store.put({ ...r, seq: Math.floor(r.seq / 1000) });
              }
            };
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          db.onversionchange = () => { try { db.close(); } catch { } dbPromise = null; };
          resolve(db);
        };
        req.onerror = () => { disabled = true; dbPromise = null; resolve(null); };
        req.onblocked = () => { dbPromise = null; resolve(null); };
      } catch {
        disabled = true;
        dbPromise = null;
        resolve(null);
      }
    });
    dbPromise = p;
    return p;
  }

  function bucketRange(worldId, actorId, before = Infinity) {
    const KR = getKeyRange();
    if (!KR) return null;
    if (before !== Infinity && (!Number.isFinite(before) || before <= 0)) return null;
    const bounded = Number.isFinite(before);
    const upper = bounded ? before : Number.MAX_SAFE_INTEGER;
    return KR.bound([worldId, actorId, 0], [worldId, actorId, upper], false, bounded);
  }

  return {
    async append(worldId, actorId, entry) {
      const rec = normalizeEntry(worldId, actorId, entry);
      if (!rec) return false;
      const db = await openDb();
      if (!db) return false;
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const done = txDone(tx);
        const store = tx.objectStore(STORE_NAME);
        store.put(rec);
        // Trim inside the SAME readwrite transaction via direct IDB callbacks (never across async/Promise awaits,
        // which can auto-commit the transaction and throw TransactionInactiveError).
        const range = bucketRange(worldId, actorId, Infinity);
        if (range && (++writesSinceTrim >= 16 || maxPerBucket <= 32)) {
          writesSinceTrim = 0;
          const countReq = store.count(range);
          countReq.onsuccess = () => {
            const over = (countReq.result ?? 0) - maxPerBucket;
            if (over <= 0) return;
            let deleted = 0;
            const curReq = store.openCursor(range, 'next');
            curReq.onsuccess = () => {
              const c = curReq.result;
              if (!c || deleted >= over) return;
              c.delete();
              deleted++;
              c.continue();
            };
          };
        }
        await done;
        return true;
      } catch {
        return false;
      }
    },

    async readPage(worldId, actorId, { before = Infinity, limit = 40 } = {}) {
      if (!validKey(worldId, actorId)) return { entries: [], hasMore: false };
      if (before !== Infinity && (!Number.isFinite(before) || before <= 0)) return { entries: [], hasMore: false };
      const db = await openDb();
      if (!db) return { entries: [], hasMore: false };
      const range = bucketRange(worldId, actorId, before);
      if (!range) return { entries: [], hasMore: false };
      const n = Math.max(1, Math.min(200, Math.floor(Number(limit) || 40)));
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const done = txDone(tx);
        done.catch(() => {});
        const store = tx.objectStore(STORE_NAME);
        const rows = [];
        await new Promise((resolve, reject) => {
          const cur = store.openCursor(range, 'prev');
          cur.onsuccess = () => {
            const c = cur.result;
            if (!c || rows.length >= n + 1) { resolve(); return; }
            rows.push(c.value);
            c.continue();
          };
          cur.onerror = () => reject(cur.error);
        });
        await done;
        const hasMore = rows.length > n;
        const page = (hasMore ? rows.slice(0, n) : rows).reverse();
        return {
          entries: page.map((r) => ({
            seq: r.seq,
            ts: r.ts,
            actor: r.actor,
            args: {
              text: r.text,
              ...(r.lang ? { lang: r.lang } : {}),
              ...(r.spoken ? { spoken: true, utt: r.utt, ...(r.t0 !== undefined ? { t0: r.t0 } : {}) } : {}),
            },
          })),
          hasMore,
        };
      } catch {
        return { entries: [], hasMore: false, error: true };
      }
    },

    async purgeSeqs(worldId, seqs) {
      if (typeof worldId !== 'string' || !worldId) return 0;
      const drop = new Set();
      for (const s of seqs ?? []) if (typeof s === 'number' && Number.isSafeInteger(s) && s >= 0) drop.add(s);
      if (!drop.size) return 0;
      const db = await openDb();
      const KR = getKeyRange();
      if (!db || !KR) return 0;
      try {
        const range = KR.bound([worldId, '', 0], [worldId, '\uffff', Number.MAX_SAFE_INTEGER]);
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const done = txDone(tx);
        done.catch(() => {});
        const store = tx.objectStore(STORE_NAME);
        let removed = 0;
        await new Promise((resolve, reject) => {
          const cur = store.openCursor(range, 'next');
          cur.onsuccess = () => {
            const c = cur.result;
            if (!c) { resolve(); return; }
            if (drop.has(c.value?.seq)) { c.delete(); removed++; }
            c.continue();
          };
          cur.onerror = () => reject(cur.error);
        });
        await done;
        return removed;
      } catch {
        return 0;
      }
    },
  };
}

/** Pure in-memory store with the identical contract (for unit tests and environments without IndexedDB). */
export function createMemoryChatLogStore({ maxPerBucket = MAX_LOCAL_ENTRIES } = {}) {
  const buckets = new Map();
  const keyOf = (worldId, actorId) => JSON.stringify([worldId, actorId]);

  return {
    async append(worldId, actorId, entry) {
      const rec = normalizeEntry(worldId, actorId, entry);
      if (!rec) return false;
      const k = keyOf(worldId, actorId);
      let map = buckets.get(k);
      if (!map) buckets.set(k, (map = new Map()));
      map.set(rec.seq, rec);
      if (map.size > maxPerBucket) {
        const seqs = [...map.keys()].sort((a, b) => a - b);
        for (let i = 0; i < seqs.length - maxPerBucket; i++) map.delete(seqs[i]);
      }
      return true;
    },

    async readPage(worldId, actorId, { before = Infinity, limit = 40 } = {}) {
      if (!validKey(worldId, actorId)) return { entries: [], hasMore: false };
      if (before !== Infinity && (!Number.isFinite(before) || before <= 0)) return { entries: [], hasMore: false };
      const map = buckets.get(keyOf(worldId, actorId));
      if (!map || !map.size) return { entries: [], hasMore: false };
      const n = Math.max(1, Math.min(200, Math.floor(Number(limit) || 40)));
      const bounded = Number.isFinite(before);
      const all = [...map.values()]
        .filter((r) => !bounded || r.seq < before)
        .sort((a, b) => a.seq - b.seq);
      const hasMore = all.length > n;
      const page = hasMore ? all.slice(all.length - n) : all;
      return {
        entries: page.map((r) => ({
          seq: r.seq,
          ts: r.ts,
          actor: r.actor,
          args: {
            text: r.text,
            ...(r.lang ? { lang: r.lang } : {}),
            ...(r.spoken ? { spoken: true, utt: r.utt, ...(r.t0 !== undefined ? { t0: r.t0 } : {}) } : {}),
          },
        })),
        hasMore,
      };
    },

    async purgeSeqs(worldId, seqs) {
      if (typeof worldId !== 'string' || !worldId) return 0;
      const drop = new Set();
      for (const s of seqs ?? []) if (typeof s === 'number' && Number.isSafeInteger(s) && s >= 0) drop.add(s);
      if (!drop.size) return 0;
      let removed = 0;
      for (const [k, map] of buckets) {
        let parsed = null;
        try { parsed = JSON.parse(k); } catch { continue; }
        if (!Array.isArray(parsed) || parsed[0] !== worldId) continue;
        for (const s of drop) if (map.delete(s)) removed++;
      }
      return removed;
    },
  };
}

export const chatLogStore = createChatLogStore();
