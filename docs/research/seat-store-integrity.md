# Seat-profile store: write authority and integrity

The design behind `server/seats.ts` (the server side of seat profiles; see also docs/reference/SEATS.md).

## Write authority

- HTTP proposals require a NAMED actor: a tokens.json bearer or a home-node-verified aid1 identity (the same two legs
  /upload trusts). The anonymous door token may not write here: a seat profile moves every wearer of an avatar, and
  `?by=` is self-asserted.
- The countersign that makes a profile load-bearing has NO HTTP path. `tools/operator/seat-accept.ts` is run by the operator on
  the box, edits the store through `SeatStore`'s own functions, and the running server notices via an mtime watch
  (reload, diff, push `avatar-profile-updated`). Bearer tokens are never logged or echoed.
- The countersign requires the revision the operator REVIEWED (`expectedRev`). Under the lock, an interleaved proposal
  moves the revision and the acceptance refuses rather than bless a record nobody looked at.

## Integrity boundaries

- The two map layers are NULL-PROTOTYPE, and the keys are schema-refused reserved names besides: `__proto__` cannot
  reach an inherited slot even if a future validator regresses. (`obj[k] ??=` on a plain object reads inherited slots
  before assigning.)
- Proposals name a ROSTER avatar: the bytes must exist to judge against. The operator-import lane may carry an
  unrostered name explicitly, and the flag is recorded as provenance.
- Every write is PROVENANCE-FIRST: the log line is appended before the snapshot renames, the in-memory store swaps only
  after both, and no caller reports success (or broadcasts) before the swap. A crash between log and snapshot leaves the
  log AHEAD, and startup folds it forward. A snapshot ahead of its log is a state with no receipt: quarantined, served as
  missing, said loudly. Provenance is always a superset of applied state. The same order holds across a power cut: the
  log line and the directory holding the log's name are fsynced before the snapshot's temp is, and the directory again
  after the rename; a log that won't sync withholds the snapshot, and a fold-forward syncs the log the same way before it
  rewrites the snapshot. A torn last line (an append cut off before its newline) is cut from the log under the write
  lock before the next append, so a whole receipt is never glued onto a fragment that won't parse.
- Two records at one revision in the log mean a forked history (a pre-lock writer or a hand edit). No fold order is
  defensible, so the store is quarantined until the operator reconciles.

## The write lock

The store has two real writers (the live server and the offline operator tool), and a check-then-act freshen is
interleavable. So every mutation runs whole under one shared on-disk lock: acquire, forced reload (never mtime trust),
precondition re-check, provenance append, snapshot rename, in-memory swap, release in `finally`.

- **The atom** is exclusive create: `openSync(…, "wx")` mints the lock file or throws EEXIST, on Windows and POSIX
  alike. The file carries `{pid, nonce, ts}`, fsynced before its descriptor closes; ownership is the nonce, never the
  path.
- **Liveness is PID-verified, never inferred from age.** A live writer delayed past an age threshold would have its lock
  stolen and history forked. `process.kill(pid, 0)` answers on this single-host design: ESRCH means the lock is
  orphaned; anything else (alive, or EPERM) is a holder to WAIT for, however old its stamp. When liveness is unknown the
  acquirer times out rather than violate exclusion. PID reuse cannot resurrect a broken claim: a reused pid is a live
  process, so the lock is simply waited on, and the nonce keeps a release from touching a lock it did not mint.
- **Breaking a dead lock is a rename-steal, not an unlink.** Rename is the atomic claim, so two breakers cannot both
  succeed; the tomb's nonce is checked against the record judged dead, and if the rename caught a newer (live) lock it is
  put back and the breaker retries. A tomb that won't parse (a lock caught between its create and its write) is put back
  too. The put-back is a link, which refuses to replace a lock another writer minted in the gap (that newer lock's owner
  then finds it gone and its commit gates refuse), so exclusion still rests on the commit gates below, not on the break
  alone (server/seats.ts putBack). A link that fails any other way (a filesystem with no hard links) drops the tomb too:
  a rename there could replace a newer lock, and the caught lock's owner is refused by its gates either way.
- **A lock that names no writer** (empty after a power cut, unparseable, or a record without a pid and a nonce) has no
  holder to verify. Once the same file (inode and bytes) has stayed that way for 1 s it is claimed with the same
  rename-steal, and broken only if the tomb is still that file. A writer between its create and its write changes the
  bytes well inside the grace; one stalled there past it loses the lock and is refused by its commit gates.
- **Acquisition is a bounded spin**, whether the holder is live or a dead lock that can't be claimed: timing out is an
  answer (the caller refuses with no state touched), not a hang.
- **The lock rides the real fs** even under fault injection: injected faults are the transaction's to survive, not the
  lock's. Only a race test's explicit `lockFs` reaches the lock's rename, link and sync.
- **Commit gates.** Immediately before each irreversible step (the log append, the snapshot rename) the writer checks the
  on-disk lock is still the one it minted. A liveness-verified lock cannot be stolen from a live holder, but if any path
  ever takes it anyway the transaction aborts. The check and the step are separate calls, so this narrows a breach to
  that gap rather than closing it. Lost
  after the append, the receipt stands and the snapshot is withheld; recovery folds it forward, or quarantines if a
  successor also appended.
