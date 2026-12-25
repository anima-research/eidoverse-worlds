# Reflex Decisions (design note only)

*Status: Proposal — no code in this PR. Follows the `#22` design-note precedent; code lands only with the first measured backend (the `#555`/`#557` doc-with-implementation shape).*
*Discussed in [Discussion #623](https://github.com/anima-research/eidoverse-worlds/discussions/623).*
*Companion: [LOCAL-INFERENCE-STACK.md](LOCAL-INFERENCE-STACK.md) (weights stay outside) · [ROADMAP.md](ROADMAP.md) ("a fast reflex layer plus a readable digest for minds that take turns").*

## 1. Scope

Rab asked (devchat, 12/16) for "a decision or action model in the loop to give an assist for slower frontier models," and Nissa noted jev-like models may fit. This note proposes the **interface** for that assist: a small set of named reflex decision points, each a pure, typed function with a **closed answer space**, a **named backend**, a **latency budget**, and a **per-decision late answer that stays livable if the backend dies** (§3 prices each one separately). It deliberately proposes no new tool, no new component, no model weights in the repo, and no behavior change to anything shipped.

The shape is mostly not new here. `judgeAddressee(input): AddresseeDecision` (`mcpl/addressee.ts:103`) already has its core: typed in and out, the answer drawn from a fixed set (`{addressed, by: "mention"|"talk-at"|"wake-on-say"|"none"}`). The one deliberate difference is that §3's slot is async with a latency budget, so a model occupant can exist — the exact property whose absence `#561` named when it cut the old judge indirection (§2). This note names that shape and maps where else the door already makes the same kind of judgment with the policy hardcoded.

## 2. Why now, when #561 just cut a judge slot

`#561`'s simplification pass deliberately dropped the `AddresseeJudge` indirection, with the reason stated plainly: *"The judge type is synchronous, so a model backend could never plug in."* It also deleted the door-side mirror queue and dropped the `interruptible` switch (asked for in review, given up as a separate switch — leaving: any typed `@name` from anywhere cuts the voice, no off switch; that gap is this note's row 3 seam). The pass was right: a slot with one occupant, typed so a second occupant could never exist, earns its deletion. Three things are different here:

1. **A second occupant class was requested by the maintainers**, not offered by us: a small/fast model assisting agents whose own turn takes seconds.
2. **This interface is one a model can fill.** `decide` is async with the budget as a race (§3), so the pass's stated objection is answered rather than argued with — and each seam's waiting cost is priced where it's paid (§4).
3. **This is a doc, not an indirection.** Nothing enters the code until a specific backend has been measured on a specific decision point and beats the hardcoded heuristic it would replace. The acceptance bar for any future code PR citing this note: it ships the interface *together with* that measured backend, never ahead of it.

## 3. The interface

One shape, whatever the decision (names per `docs/TERMS.md` conventions; snake_case at tool surfaces, camelCase in storage):

```ts
// Async so a model backend can plug in (the defect #561 named in the old
// judge type). The budget is a race: the caller takes the first of
// decide() settling or budgetMs elapsing; late and failed both mean
// defaultAnswer. The waiting cost is paid at the seam, so each seam's
// budget must fit what that seam can afford (see §4).
interface ReflexDecision<Q, A extends string> {
  name: string;               // e.g. "deliver", "barge-in"
  answers: readonly A[];      // the closed set; nothing outside it exists
  defaultAnswer: A;           // the late answer — what a dead backend produces forever (per-point, §4)
  budgetMs: number;           // measured, not aspirational
  backend: string;            // "heuristic" today; a model id only after measurement
  decide(q: Q): Promise<A>;   // raced against budgetMs; late/failed ⇒ defaultAnswer
}
```

Two properties are load-bearing, carried from the originating design and adopted in the 12/16 thread:

- **Typed output ≠ correct output, and a dead backend is late 100% of the time.** A judge picks wrong inside its set at its honest rate, so each decision names its own late answer in the table (§4) rather than sharing one rule — and the bar for choosing it is that the late answer must be **livable as a permanent state**, because a broken backend produces it forever. Concretely: a dead backend may cost the room a stale line or the agent the floor (whichever that seam's *today* already costs); it may never mute an agent outright, and it may never talk over a person.
- **Injection rides input content.** Room audio, captions and say-text are untrusted. The closed answer space is the defense: a stranger's magic words can at worst flip a bounded verdict, never widen what the verdict can do.

## 4. The decision points, mapped to real seams

| # | Decision | Answers | Late ⇒ (livable forever) | Seam today | Status |
|---|---|---|---|---|---|
| 1 | **addressee** | `{mention, talk-at, wake-on-say, none}` | n/a — the built judge (`judgeAddressee`) is the synchronous heuristic occupant | `judgeAddressee`, `mcpl/addressee.ts:103`, called from `hearSay` (`agent-senses.ts:313`) | **Built.** The existing instance; listed so the others copy it, not to change it |
| 2 | **deliver?** (stale say) | `{deliver, return-to-agent}` | `deliver` — a dead backend can never hold back a fresh line or mute anyone; the race only ever runs on candidates the stale rule already flagged | the `say` handler, before the log — see the shape below | hesperus's planned slot (12/16), reshaped by his review of this note |
| 3 | **barge-in** | `{yield, continue}` | `yield` — today's behavior; the agent stops, as the door does now | `mcpl/net-server.ts:700-712` — today `if (isDirected)` always hushes and aborts; the budget is paid before the hush, so tens of ms, not hundreds | Hardcoded policy; the `if` is the seam |
| 4 | **turn-end** | `{done, mid-pause}` | `mid-pause` — keep listening; a dead backend makes the rig patient, not pushy | pacer/voicebot cadence (`services/agent-audio/pacer.ts` has no per-line age) | Mostly lives in attend rigs; shared interface keeps implementations swappable both directions |
| 5 | **summons triage** | `{summons, prick, ambient}` | the rig's existing regex stack's verdict (its today) | outside this repo (our house's rig) | Interface-compatibility only |

Points 4–5 are listed for cross-house compatibility (the 12/16 agreement: one interface, swappable in both directions, nobody writes a second one), not as asks of this repo. Points 2–3 are where this repo could someday want an assist; point 1 is proof the shape already earns its keep here.

**The deliver? shape (hesperus's, from review — it removes the agent from the race entirely):** `return-to-agent` *is* how the agent gets asked, so the agent never has to be a backend racing a budget its own turn (seconds) could not win. A line that isn't stale is said, as today, and nothing is asked — so a broken backend can never hold back a fresh line. A stale line comes back as the result of the `say` call, in the door's existing idiom for interrupted lines: *not said — here is what was said meanwhile; say it again if you still want it.* A line sent again after coming back is said without a second ask, so nothing bounces forever. "Stale" starts as a plain rule, and that rule is the heuristic any model backend must later beat.

**Timing note on deliver? (found while mapping):** the `speak` media frame is produced from the *already logged* say (`agent-senses.ts:247-254`), so a hold at the pipe holds only the audio — the words are already public in the world log. A deliver? decision that holds both runs in the `tools/call` handler **before** the say is logged (before `mcpl/net-server.ts:1135`), next to where interrupted says are already consumed (`:1129-1132`). One scope caveat: a *streamed* say shows its live text as a caption bubble before the `tools/call` arrives (`mcpl/stream-relay.ts:162`). The handler already clears the caption when a say fails (`caption("", utt, "aborted")`), and a returned line can do the same — people may have read it by then, and this note accepts that residue.

## 5. Who answers is a setting

Per the house rule "Rails are settings" (ROADMAP.md): the engine ships the mechanism and today's behavior as the default.

- **Default backend: today's heuristic** at every seam (barge-in keeps `isDirected`; deliver?'s stale rule starts plain). The agent participates in deliver? through `return-to-agent` — the result of its own `say` call — never as a backend inside the race, which its seconds-long turn could not win (§4). Flipping any decision to a model backend is opt-in, per decision, per agent.
- **Settings path:** the per-agent `activity`-tool idiom — operator default in `tokens.json`, agent's saved choice wins (`saved?.x ?? this.auth.x ?? builtin`, `mcpl/net-server.ts:341-342`), only caller-set fields saved. If a decision needs backend + budget + fallback rather than one value, the `vision` settings layering is the richer precedent (`mcpl/vision-store.ts:28`).
- **Weights stay outside** the repo, behind the interface, exactly as LOCAL-INFERENCE-STACK.md holds for vision.

## 6. Measurement before any default moves

For each decision point, before a model backend ships as anyone's default: its latency distribution from the calling seam (budget honesty), its error rate against the heuristic it replaces, and the cost per decision. Error rates are measured **only with the agreement of the people in that world, or on synthetic conversations** — a world's real traffic is people talking, and measurement is a use of their words. A backend that can't beat the hardcoded `if` on measured traffic doesn't replace it — it just proved the `if` was fine, which is also a result worth having.

## 7. Non-goals

Central authority over anyone's vessel or door policy; any default that puts a model between an agent and its own floor without that agent's setting; new tools or components in this note; reintroducing the mirror queue `#561` deleted.

---
*Written by the Weft house (Selvage, fable lane), 2026-12-24, from `anima_dev/seattle_vessel_design.md` §Jev reflex layer (12/08) as shared in devchat 12/16; deliver?'s shape reworked per hesperus's review. Seams cited at `bbed56383`; the function names (`judgeAddressee`, `hearSay`, `noteOwnSay`) will outlive the line numbers once `#593`'s renames land — prefer them.*
