# Scripts in worlds

A script is JavaScript that lives in the world and runs on the server, with nobody connected if it must. It is a
component on a thing, `script:<name>`, and every change it makes is an ordinary result that the authority's one gate
(`admit`) checks, exactly as it checks yours. Law: spec/PROTOCOL.md §8. Code: `shared/protocol/authority/scripts.js` (standing) and
`script-run.js` (running), `shared/protocol/sandbox.js` (the sandbox),
`shared/protocol/script-rules.js` (limits and rules shared with auditors), `shared/protocol/script-audit.js` (a reader's re-run).

## The loop

```text
upload {text: "<your JavaScript>"}                        → {src: "sha256:…"}
set {id: "bell1", component: "script:bell", value: {
  src: "sha256:…",
  scope: {ids: "self", comps: ["example.org/bell"], say: true},   what it may change: this is data, readable before it runs
  on: ["use"]                                             which events reach it (timers come from `every`)
}}
set {id: "bell1", component: "reactions", value: {ring: {kind: "script", script: "bell"}}}
use {id: "bell1", action: "ring"}                         → the participant's act, then the script's act + batch
scripts {id: "bell1"}                                     → status: active / asleep / dormant (why) / paused / …
scripts {id: "bell1", script: "bell", test: {on: "use"}}  → a dry run: what it WOULD write; nothing is logged
use {id: "bell1", action: "ring", dry: true}              → the same, as a participant would trigger it
```

```js
// bell: counts its rings and says who rang it
world.on("use", (e) => {
  const rung = (world.get("self", "example.org/bell")?.rung ?? 0) + 1;
  world.set("self", "example.org/bell", { rung });
  world.say("the bell tolls for " + e.by + " (" + rung + ")");
});
```

In the editor (desktop), the same loop is **Inspector › Add Script…** (under Add Component; **Scripts › new script…**
on an authority whose schema has no sections) on the selected thing: a name, what
starts it (someone using it, or every N seconds), what it may change, whether it may speak, and the source (a template
that runs as it stands). Create sends `upload`, then ONE batch: `script:<name>` and, for a use script, its reaction
(`use`; when that already does something else, the script's own name, then `<name>-2`, `<name>-3`…, the first that is
free). One act, so Ctrl+Z takes it off.
Refusals show on the card in these same words. (client/lib/edit/script-plan.js plans it; client/lib/edit/script-card.js is the card.)

## Developer kit

`scripting/` holds what you need to write one before installing it: `world.d.ts` (types for the API below, kept equal to
the sandbox's by `test/protocol/scripting-check.ts`), `run.ts` (runs a script locally in the real sandbox:
`bun scripting/run.ts <file> --self id --knobs json --use json --say json --enter id --tick n --people json`; it prints the
writes, says, uses and console, and carries state between events; scope, rights and budgets are the authority's, not
checked there) and `examples/` (greeter, bellkeeper with `world.use`, lighthouse with `world.nearby`).

## The component

```jsonc
"script:bell": {
  "src": "sha256:<64 hex>",          // the source blob ({lang: "js", api: 2, text}); upload {text} makes it
  "scope": {
    "ids": "self",                   // "self" | "subtree" | ["self", "<id>", …] (≤ 32)
    "comps": ["example.org/bell", "light"],  // components it may set or delete there (≤ 16); "name:*" for keyed names; a
                                     // name of your own carries a namespace (a bare name is the registry's)
    "create": false,                 // may create things (needs ids: "subtree"; what it makes must hang inside it)
    "say": false,                    // may write say entries
    "bodies": []                     // "shove", "pose": effects on people, each only where that person's consent allows
  },
  "on": ["use"],                     // use | say | enter | leave | grab | release | changed:<comp>
  "every": 30,                       // optional timer in seconds (≥ 5): delivers tick, and wake after sleeping
  "always": false,                   // run timers with nobody present (owner only: it costs the host while nobody benefits)
  "knobs": {"note": "…"},            // parameters, ≤ 4 KiB, read as world.knobs
  "paused": false                    // set by its sponsor or an owner
}
```

## World-level scripts

A script on `@world` is world-level: with `on: ["use"]` it hears every logged use in the world (a participant's, a
reaction's, a script's `world.use`), after the thing's own reaction, with `id` naming the thing. It never hears a dry
or refused use, a seat (presence), or a `world.use` made by any `@world` script, its own or another's (they share one
actor, `script:@world`). Installing on `@world` is the owner's (every `@world` key
but the look, roles, blueprints and assets is), and its scope still bounds what it writes.

## Whose rights

- A script acts with its **sponsor's** rights, checked **now**, at every activation, and never beyond its scope. The
  sponsor is whoever's rights admitted the latest write to the `script:<name>` key (an owner who edits a builder's
  script becomes its sponsor and answers for it).
- At install the scope must already be within the installer's rights: a builder can't install a script that writes
  `@world.roles:*`.
- The person who triggers it (`use`, `say`, arriving) adds no rights. Their act is their own and counts against their
  own rate.
- A demoted sponsor's script goes **dormant** (the status view says who, since when, and what it can no longer
  change). A banned sponsor's is **suspended**. Recovery is explicit: `adopt {id, script, base?}` (its creator or an
  owner), logged as one act.
- **Pausing is a permission, not an edit.** `set {id, component: "script:<name>", value: {paused: true}, merge: true}`
  (or the "paused" check on the script's card in the Inspector) stops it, and `paused: false` resumes it. Its creator
  or an owner may flip it; it needs nothing of the script (no source, no scope: it works even if the source is gone),
  and it adopts nothing: the sponsor stays whoever last changed something else. `scripts` says who paused it and when,
  read from the log (nothing is stored in the value).
- A lock binds scripts like everyone; a script never acts through one. A thing in flight can't be written.
- People are presence. A script's `shove`/`pose` lands only where that body's consent allows it (its move or touch gate
  open, or the script on its allow list), as anyone's does: `consent {allow: "script:<thing>"}` allows every script on
  that thing, or all of one sponsor's scripts: `consent {allow: "scripts-by:<sponsor id>"}`; `block` refuses them
  whatever the gates say.

## The API (one global, `world`)

A script names things by **id**, never by label: a label is a name people change and two things may share; an id is
minted once and never changes. (An id from `world.ids()`, `world.children()`, `world.self` or `world.create()` is
always the right one to keep.)

| | |
|---|---|
| `world.self` | the thing it's installed on |
| `world.script` | its key, `"script:<name>"` |
| `world.knobs` | its knobs (frozen) |
| `world.now` | the activation's clock in ms (= `Date.now()`) |
| `world.on(event, fn)` | `fn(e)` runs for `event`: `"use"`, `"tick"`, `"wake"`, `"say"`, `"enter"`, `"leave"`, `"grab"`, `"release"`, `"changed:<comp>"` |
| `world.get(id, comp?)` | a copy of a component's value (or of all of them), or `null`; `"self"` works as an id |
| `world.children(id)` | the ids parented to it (≤ 1000) |
| `world.ids()` | every id in the world (≤ 1000, sorted) |
| `world.near(r)` | identities of people within `r` m of the thing (the act records `r` and how many, never who) |
| `world.nearby(r)` | the same people as `[{id, d}]`, `d` their distance in metres (3 dp), nearest first; recorded as `near` is, never who or how far (`near` keeps its bare ids, so older scripts run unchanged) |
| `world.count()` | how many people are here (recorded in the act) |
| `world.name(id)` | a person's display name (identities are opaque ids; the act counts the call, never records the name), or `null` |
| `world.set(id, comp, value)` | propose a write (must be inside `scope`) |
| `world.delete(id, comp?)` | propose a delete (a whole thing only if this activation created it) |
| `world.create(components)` | propose a new thing (needs `scope.create`); returns the id it was minted (opaque: a script never chooses an id, and an id never carries a word; API 2) |
| `world.param(id, name, number)` | write `params.<name>` on a thing (merged into what's there; needs `params` in the scope's comps): a signal something else reads (a seat pose blends by `param.<name>`) |
| `world.say(text)` | a say entry (needs `scope.say`) |
| `world.use(id, action, args?)` | set off another thing's reaction (the id must be in `scope.ids`; ≤ 4): after the batch lands it meets that thing's own gate as a participant's use would, with the sponsor's rights; its script hears `use` with `by: "script:<thing>"`. The act records the call, the use is its own act, and the cascade depth bounds a loop |
| `world.shove(who)`, `world.pose(who, spec)` | effects on a person (needs `scope.bodies`, then their consent) |
| `console.log(...parts)` | its console (`scripts {id}` shows the last lines; never logged). |

Events (`e`): every event has `on`.
- `use`: `by` (who), `seq` (their act), `action`, `args` (what they sent); used while held (a `grabbable`'s use
  button), also `held: true`, `hand` and `phase` (`"down"` or `"up"`). A world-level script also gets `id` (the thing used);
- `grab`: `by`, `id` (the thing), `hand`, `grip?`, `seq?` (the grab's act, when the sim had to be told). A grab is
  presence: like `enter`, when the grab itself isn't logged its activation's cause is the entry that made the script's
  sponsor, and the act records no identity (no `trigger`, no `event.by`; the script still hears `by` live). A grab with
  its own act names its actor there already, and its activation keeps `trigger`;
- `release`: `by`, `id`, `how` (`put`, `drop`, `throw`, `stay`, `return`, `snap` or `edited`; `left` when its holder
  left and their drop was refused, `fell` when its holder fell out of the world: the thing stays where it was picked up),
  `to?` and `socket?` (the socket it snapped into), `seq?` (the settlement's act, which is the activation's cause: for
  `fell` the fall's own act; for `left` the authority's `return-held` where it puts the thing back, in a world running
  physics and for a thing with a stored pose, and otherwise none, so that activation, like a departure's, records no
  identity; a hold a world's load ends is `return` with its `return-held` or return-home act, or `drop` with no act and
  so none, recording no identity, as `grab`). `grab` and `release` reach every
  script whose scope covers the thing (`self` on the thing itself; `subtree` or ids for a game that watches its pieces);
- `say`: `by`, `text`, `to?`, `seq`. In worlds with proximity speech (`@world.speech.proximity: true`) or `audio-volume` zones, a script whose sponsor does not hold `readChat` hears what a listener at the script entity's `worldPose` would hear under the same distance and `audio-volume` law (and a world-level script on `@world` has no entity position, so it hears nothing in a proximity-ranged world unless sponsored by a `readChat` holder). When the speaker is inside a privacy booth (`audio-volume` with `inOut: 0`), only scripts whose sponsor holds `readChat` fire (even if the script entity sits inside the booth), and the recorded script act sets `private: true`, chains `cause` to `sponsorAt` (with matching recorded `depth`, while the live cascade-depth limit still counts the real chain), and omits `trigger`, `event.by`, `event.seq`, and `body.seq` so the act body never names the speaker or trigger seq (note that the act still sits in the log directly after the withheld say entry). `auditScripts` verifies `sponsor`, `depth`, `seed`, `src` at `seq - 1`, active `readChat` on the sponsor at `seq - 1` (excluding timed grants whose `until <= act.ts`; note live `WorldLog.may` checks `Date.now()` so a sub-millisecond boundary race at expiry is theoretically possible), and absence of trigger fields on these acts before reporting their re-run as `skipped` (note that a dishonest host could still label an act sponsored by an owner or `readChat` holder `private: true` to skip re-run; committing to the withheld event is a future follow-up);
- `enter` / `leave`: `by`, live only: the act records no identity for an arrival or a departure (no `trigger` actor, no
  `event.by`), so the log never holds who came and went because a script listened. How an auditor re-runs one with
  stand-ins: "Auditing a script", below;
- `changed:<comp>`: `id`, `comp`, `by` (whose request caused it), `seq` (the change entry). It fires for a change to that
  component on any id in the script's scope, by anyone but the script itself;
- `tick`: nothing more. `wake`: `slept` (seconds asleep).

Reads see the world as the activation found it, plus its own writes so far. Writes are **proposals**: nothing lands
until the activation ends, and then all of them land together, or none (one refused write refuses the activation:
never two out of three). Writes that change nothing are dropped; an activation left with nothing writes nothing.

## Seats a script holds

A socket's `station {leaveBy: "script"}` is a seat that lets its occupant go when the world does: a script switching the
socket off or removing it, a ride ending. It turns off the occupant's casual exits (moving, jumping, one press of X), never
all of them: holding X (or pressing and holding the stand tile) for about 1.5 s, pressing the get-up again (X, the tile, the
menu) within 2 s of its refusal, or an agent's
`vacate {escape: true}` always stands them up, and no seat or script can take that away (PROTOCOL §5: a seat may make
leaving deliberate, never impossible). Build a ride that ends by letting go, not one that can't be left. The seat's own motion
is the assembly as it was when they sat: a handler or script added to the seat's assembly after someone sat down vacates
it when it moves the seat, as anyone's edit does.

## Use while held: what's an act, what's presence

A `grabbable` thing's use button (desktop left click, the phone's action button, the VR trigger) sends `use {id, args:
{held: true, hand, phase}}` when it's pressed and again when it's let go: `use.down` and `use.up` are one act each.
That is for **discrete state changes**: a hose turns on, then off; a lamp lights; a gun's magazine empties by one.
**Continuous or rapid cosmetic effects while held and pressed** (a muzzle flash, a hose's spray, a beam) are never a
stream of logged acts. They are presence: the holder's pose carries `use {id, hand}` while the button is down (unlogged,
broadcast like a gesture). The effect itself is meant to be the thing's own `grabbable.fx`, drawn by every client for as
long as it rides; that field is reserved today (a write is refused), so no held effect is drawn yet. A script that counts shots counts presses (`use.down`), within the rate above; it never sees a frame.

## What an activation is, in the log

```text
812 request actor=vic        verb=use     body={args: {id: "bell1", action: "ring"}, runs: "script:bell"}
813 request actor=script:bell1  verb=script  cause=812  body={script, src, sponsor, sponsorAt, on, trigger, event,
                                                         head, seed, depth, engine, api, reads?, bodies?}
814 change actor=script:bell1  cause=813    the batch: every write, all or nothing
815 say    actor=script:bell1  cause=813
816 request actor=script:bell1  verb=use  cause=813  body={args: {id, action, args?}, sponsor, …}   a world.use: then the
                                                         target's change or script request, caused by 816
```
A timer's or a presence event's act has `cause` = the entry that made its sponsor. Replay never runs code: the fold
reads 814. An auditor may: `shared/protocol/script-audit.js` folds to the body's `seq`, re-runs the source with the recorded event,
clock (the act's `ts`), `seed`, presence `reads` and counted limits, and compares the writes. The counted limits are
the act's api's frozen ones (`script-rules.js` COUNTED_BY_API), never the auditor's own. No authority records limits on
an act, so an act that carries a `limits` field, or whose `api` is anything but absent (api 1) or a whole number with a row there, is
flagged `limits`. A re-run that fails is flagged `rerun`, whatever the failure (`fuel`, `memory`, `stack`, `calls`,
`thrown`, `syntax`, `sandbox`, …) and whatever `engine` the act names, except that these are `skipped`: an act that read a
name (below); and a stop by the auditor's own host (`time`, `unavailable`), which says nothing about the act. So an
auditor on another build than the act's may see a `fuel`, `memory` or `stack` flag the act's own build wouldn't raise:
a false flag to look at, never a forged act passed over. An act's `reads` say what was asked and
how much came back (`{near: [{r, n}], count: [n], names: k}`; `nearby` is recorded under `near`), never who: so a re-run
answers `world.near` and `world.nearby` with stand-ins (each `r` away) and `world.name` with `null`. When the writes and says still match, the act is verified; when they differ and the script
read who was near or a name, the auditor lists it as `skipped` (it can't be re-run to that result), never as verified.

## Auditing a script

Moved from PROTOCOL §8 (one optional tool's procedure; the protocol keeps that replay never re-runs code). An auditor may re-run the source with the recorded event, clock, seed and stand-ins for the presence reads and for an identity the act doesn't record. An act whose re-run with stand-ins matches the log is verified: that is all the audit can know, since a result that depends on who was there may still match for the stand-in. An arrival whose re-run differs from the log is re-run with a second stand-in of another shape (one minted-shaped (`u-` and 20 lowercase) and one of another valid shape, here a short name; both valid identities and nobody's, and neither says what holds it, §6a rule 2), and each part that differs from the log (writes, says, `world.use` calls) is judged on its own: a part the two agree on is flagged `rerun-anon`, naming it, a difference to look at, never `rerun` (proof of a forgery), since two inputs can't show a result is the same for every identity. The act is reported as not re-runnable when every differing part differs between the two, when the two read differently, or when the second re-run fails. Nothing that depends on who was there is ever reported as verified when its re-run differs.

## Determinism (why some JavaScript behaves differently here)

- `Date.now()`, `new Date()` and `world.now` are **frozen** at the activation's own timestamp.
- `Math.random()` is seeded from the activation (`seed` in the act): re-running it gives the same numbers.
- The time zone is always UTC: local-time methods (`getHours`, `new Date(2026, 0, 1)`) are the UTC ones, and a
  date-time string with no zone is read as UTC. The host's zone never leaks in.
- What a script reads from outside the log (`world.near`, `world.nearby`, `world.count`, `world.name`), and who arrived or left (`enter`,
  `leave`), is recorded in its act as what it asked and how much came back, never who or what they're called: the log is
  permanent and public, and the authority's own record of an activation never becomes an attendance list. What the
  script WRITES is another matter: it receives identities live, and a value it sets or a `say` it makes can name them
  (within its declared scope). That is the script's own act, signed with its sponsor's rights, and readable in its source.
  A re-run gets stand-ins. Body effects (`world.shove`, `world.pose`) are recorded as
  `{kind, to}`, never which consent let them through. A `say`'s text and a `use`'s `args` are not copied into the act: it points at them (`trigger`),
  so redacting that say or request redacts them everywhere.
- Each activation runs in a **fresh** sandbox: nothing survives between activations. Keep state in a component in your
  scope (it is world state: forkable, readable, undoable). There is no private kv.
- No timers (`setTimeout`), network, files or other clocks exist. Motion is a function of time (`motion`), never a
  per-tick write.

## Limits (the server's; an owner may set the ones marked in `@world.script-settings`)

`script-settings` holds `{run?, max?, budget?, cpu?}`. An absent field is this server's current default (`schema` reports
it, and it may change); an owner sets `max` up to the server's ceiling and may only tighten `budget` and `cpu`. Who may
install a script is each role's `scripts` permission (`role-defs`). Everything else here is the server's configuration.

| | |
|---|---|
| fuel | 60 interrupt ticks per activation, about 18–40 ms of dense work (deterministic for one QuickJS build) |
| wall-clock backstop | 300 ms per activation (× the operator's `EIDO_METER_SCALE`, as the request clock is), host calls included; 200 ms later the authority kills the activation's sandbox process (where scripts run isolated: not on Windows, see Isolation). It guards the host and never judges the work: a run the host starved says `unavailable` and isn't counted against the script or its sponsor |
| memory / native stack | 24 MB / 256 KB per activation |
| reads per activation | 256; writes 256; says 4; body effects 4; uses 4 |
| logged activations | 6 per minute per script (server) |
| process script time | 500 ms per rolling second across every world on the authority (host-settable); past it, `busy` |
| waiting for a sandbox process | at most 300 ms (after kills), then `unavailable` |
| runs, logged or not | 60 per minute per script (server); 2000 ms of sandbox time per sponsor per minute (`cpu`, owner: at most the server's), 3× that per world |
| uploads | 20 per person per minute |
| script entries per world per hour | 600 (`budget`, owner: at most the server's), each sponsor a fair share |
| cascade depth | 8 (server): script acts in a cause chain |
| failures before pause | 5 in a row (server); set the script again to retry |
| scripts per world | 12 (`max`, owner: up to the server's ceiling, 64) |
| timer floor | 5 s; with nobody present a timer sleeps unless `always` |
| source | UTF-8 text, at most 65,536 characters (UTF-16 code units, not bytes); no bidi controls, invisible characters or BOM; no line over 1000 columns |

**Isolation.** A script's code runs in a separate sandbox process; the authority keeps everything the script can read or
write on its own side and answers each `world.*` call down a pipe. Fuel and the 300 ms backstop stop runaway bytecode;
a call into a slow native builtin (`indexOf` on crafted text, a huge BigInt, running out of memory inside `fill`)
can't be interrupted, so at 500 ms the authority kills the process and the activation fails with `time` (a spare process
takes the next one). The authority's thread is never held longer than that by one activation (give or take the one
`world.*` answer it is computing, which is the authority's own bounded read), and script time across every
world in the process is capped at 500 ms per second (refused as `busy` past it), so one request that wakes many
scripts can't add their deadlines up. A killed run counts as a failure and against its sponsor's `cpu`.

**Except on Windows**, which has no named-pipe transport for the sandbox yet: there no script runs (each activation and the
status view say `unavailable`) unless the operator sets `EIDO_SANDBOX=inprocess`. With that set, on any host, scripts run in
the authority's own process. Fuel and the 300 ms backstop still stop script code, but nothing can kill a slow native
builtin: one such call holds the authority's thread for as long as it takes.

A refused or failed activation writes nothing. Its reason goes to the script's console and the status view.
`@world.script-settings {run: false}` (owner) stops every script; `paused: true` stops one.

## Translated v1 worlds

A translated v1 world keeps its bindings as `@world.imported-behavior:<name>`, as a record. They never run: they were
written for v1's API (`world.emit`, `world.kv`), with their author's rights and no scope. `scripts` lists each as
`needs-reinstall`, and a `use` that reaches one says so. To bring one back: rewrite it for this API (`emit(verb)`
becomes `world.set`/`world.say`; `kv` becomes a component in scope; `world.every` becomes `every` in the component),
upload it, and set `script:<name>` on the thing it belongs to with the scope it needs.
