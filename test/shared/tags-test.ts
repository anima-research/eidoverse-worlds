// tags-test.ts — unit & authority checks for shared/tags.js, the `tags` component,
// `who: {people}` / `actorMeetsWho` trust gating, and `spawn-point` who/priority/radius.
// @ts-nocheck
import {
  isValidTag, isValidTagPattern, matchesTagPattern,
  setPersonTag, removePersonTag, getPersonTags, getPersonTeam,
} from "../../shared/tags.js";
import { isWhoValue, whoWords } from "../../shared/protocol/roles.js";
import { actorMeetsWho } from "../../shared/protocol/authority/rights.js";
import { spawnOf, atASpawn } from "../../shared/spawn.js";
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

// 3. Authority checks: tags component, spawn-point who/priority/radius, trust-gated tags, and WH3 refusals
const W: any = scratchWorld("tags");
W.seed({
  crate: { label: "crate", transform: { pos: [0, 0, 0] } },
  gate: { label: "gate", transform: { pos: [5, 0, 0] } },
  vip: { label: "vip", transform: { pos: [10, 0, 0] } },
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
  && actorMeetsWho(W.world(), W.state(), A, { people: [A] }, "crate")
  && !actorMeetsWho(W.world(), W.state(), B, { people: [A] }, "crate"));

// spawn-point who + priority + radius + trust-gated tags
const w = W.world();
w.play = makePlay();
S.check("T8 spawn-point accepts who (tag:* and {people}), radius, and priority; untrusted tag setter opens nothing", (() => {
  const r1 = set("gate", "spawn-point", { who: "tag:team:red", radius: 3, priority: 5 });
  const r2 = set("vip", "spawn-point", { who: { people: [B] }, radius: 1, priority: 10 });
  const st = W.state();
  const noneA = atASpawn(st, [5, 0, 0], { actor: A, w }) || spawnOf(st, { actor: A, w })?.id === "gate";
  // Untrusted setter (B is basic and cannot edit gate)
  setPersonTag(w.play, A, "team:red", { setter: B });
  const untrustedA = actorMeetsWho(w, st, A, "tag:team:red", "gate");
  // Trusted setter (owner)
  setPersonTag(w.play, A, "team:red", { setter: W.owner ?? "olive" });
  const trustedA = actorMeetsWho(w, st, A, "tag:team:red", "gate") && spawnOf(st, { actor: A, w })?.id === "gate" && atASpawn(st, [7.5, 0, 0], { actor: A, w });
  // Higher-priority vip spawn wins for B
  const vipB = spawnOf(st, { actor: B, w })?.id === "vip";
  return r1.ok && r2.ok && !noneA && !untrustedA && trustedA && vipB;
})());

// WH3: components that don't read tags refuse who: "tag:..." in words
{
  const no = ["grabbable", "physics", "reactions"].map((c) =>
    set("crate", c, c === "reactions" ? { ring: { kind: "say", text: "hi", who: "tag:team:red" } } : c === "physics" ? { kind: "dynamic", who: "tag:team:red" } : { who: "tag:team:red" }),
  );
  S.check("T9 where nothing reads a tag it is refused in words",
    no.every((r: any) => !r.ok && /can't be a tag/.test(r.refused?.reason ?? "")), no);
}

S.done();
