// tags-test.ts — unit & authority checks for shared/tags.js, the `tags` component,
// `who: {people}` on grabbable/spawn-point, and real visitor arrivals through gated spawn-points.
// @ts-nocheck
import {
  isValidTag, isValidTagPattern, matchesTagPattern,
  setPersonTag, removePersonTag, getPersonTags, getPersonTeam,
} from "../../shared/tags.js";
import { isWhoValue, whoWords } from "../../shared/protocol/roles.js";
import { admits } from "../../shared/protocol/authority/rights.js";
import { spawnOf, fallBackOf } from "../../shared/spawn.js";
import { scratchWorld } from "../harness/scratch-world.ts";
import { suite } from "../gate/suite.ts";

const S = suite("tags");
const A = "u-aaaaaaaaaaaaaaaaaaaa", B = "u-bbbbbbbbbbbbbbbbbbbb";

// 1. Tag grammar, wildcard matching, and single-team invariant
S.check("T1 tag grammar accepts lowercase/digits/colons/hyphens (1–32) and rejects uppercase/spaces/empty/long",
  isValidTag("ball") && isValidTag("team:red") && isValidTag("a-1:b")
  && !isValidTag("") && !isValidTag("Team:red") && !isValidTag("a b") && !isValidTag("-bad") && !isValidTag("a".repeat(33)));

S.check("T2 wildcard patterns match exact prefix:* and reject bare * or double wildcards",
  isValidTagPattern("team:*") && isValidTagPattern("team:red")
  && !isValidTagPattern("*") && !isValidTagPattern("team:*:x")
  && matchesTagPattern(["team:red"], "team:*") && !matchesTagPattern(["teamred"], "team:*") && matchesTagPattern(["ball"], "ball"));

const makePlay = () => { const m = new Map(); return { get: (k: string) => m.get(k), set: (k: string, value: any) => { m.set(k, { value }); return { changed: true }; } }; };
{
  const play = makePlay();
  setPersonTag(play, A, "team:red");
  setPersonTag(play, A, "vip");
  setPersonTag(play, A, "team:blue"); // single-team invariant replaces team:red
  const tags = getPersonTags(play, A);
  S.check("T3 single-team invariant replaces previous team:* tag while keeping other tags",
    getPersonTeam(play, A) === "blue" && tags.includes("team:blue") && !tags.includes("team:red") && tags.includes("vip") && tags.length === 2, tags);
  removePersonTag(play, A, "vip");
  const after = getPersonTags(play, A);
  S.check("T4 removePersonTag removes only the named tag",
    !after.includes("vip") && after.includes("team:blue"), after);
}

// 2. who: {people} shape & words
S.check("T5 who accepts {people: [1..64 identities]} and rejects empty or non-identities",
  isWhoValue({ people: [A] }) && isWhoValue({ people: [A, B] })
  && !isWhoValue({ people: [] }) && !isWhoValue({ people: [""] }) && !isWhoValue({ people: [42] })
  && whoWords({ people: [A] }) === A && whoWords({ people: [A, B] }) === "2 named people");

// 3. Authority checks: tags component, who: {people}, and real move arrivals at gated spawn-points
const W: any = scratchWorld("tags");
W.seed({
  crate: { label: "crate", transform: { pos: [0, 0, 0] } },
  vip: { label: "vip", transform: { pos: [10, 0, 0] } },
  stage: { label: "stage", transform: { pos: [20, 0, 0] } },
});
for (const p of [A, B]) W.call("set", { id: "@world", component: `roles:${p}`, value: { role: "basic" } });

const set = (id: string, c: string, v: any) => W.call("set", { id, component: c, value: v });
S.check("T6 tags component accepts up to 16 unique valid tags and refuses invalid, duplicate, or >16",
  set("crate", "tags", ["ball", "team:red"]).ok
  && !set("crate", "tags", ["BadTag"]).ok
  && !set("crate", "tags", ["ball", "ball"]).ok
  && !set("crate", "tags", Array.from({ length: 17 }, (_, i) => `t${i}`)).ok);

// who: {people} admits listed person and refuses unlisted person on grabbable
S.check("T7 grabbable with who: {people} admits the named person and refuses others",
  set("crate", "grabbable", { who: { people: [A] } }).ok
  && admits(W.state(), A, { people: [A] })
  && !admits(W.state(), B, { people: [A] }));

// Real visitor arrival via `move` through the authority:
// Only a VIP spawn for A exists at [10, 0, 0] (radius 3, priority 5).
// - A arrives at [12.5, 0, 0] (inside custom radius 3) -> OK!
// - B trying to arrive at [10, 0, 0] (VIP spawn) -> REFUSED ('spawn')!
// - B arriving at the usual start [0, 0, 0] -> OK (fallback when no spawn admits B; gating a spawn never locks visitors out)!
S.check("T8 real move arrival honours spawn-point who + radius, refuses uninvited visitors there, and lets them arrive at the usual start", (() => {
  const r1 = set("vip", "spawn-point", { who: { people: [A] }, radius: 3, priority: 5 });
  const aAtVip = W.call("move", { to: [12.5, 0, 0] }, A);
  const bAtVip = W.call("move", { to: [10, 0, 0] }, B);
  const bAtStart = W.call("move", { to: [0, 0, 0] }, B);
  const spA = spawnOf(W.state(), { actor: A });
  const fbB = fallBackOf(W.state(), { actor: B });
  return r1.ok && aAtVip.ok && !bAtVip.ok && bAtVip.refused?.code === "spawn" && bAtStart.ok
    && spA?.id === "vip" && fbB?.id === null && fbB?.pos[0] === 0;
})());

// Priority: a higher-priority open spawn wins for A over a lower-priority one, and `tag:` in `who` is refused until play lands
S.check("T9 higher priority spawn wins for admitted visitors, and tag: in who is refused until play lands", (() => {
  const r2 = set("stage", "spawn-point", { who: "basic", radius: 2, priority: 10 });
  const spA = spawnOf(W.state(), { actor: A });
  const spB = spawnOf(W.state(), { actor: B });
  const noTag = set("stage", "spawn-point", { who: "tag:team:red" });
  return r2.ok && spA?.id === "stage" && spB?.id === "stage" && !noTag.ok && noTag.refused?.code === "shape";
})());

S.done();
