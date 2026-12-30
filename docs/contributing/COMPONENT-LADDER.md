# Adding a component

A component is a word worlds store, so other people's worlds live with it for years. This page is the short version;
the binding rules are [PROTOCOL](../../spec/PROTOCOL.md) §4 and §10.

## Does it belong in the engine?

The same test Godot uses: it goes in if **many worlds need it often**, or if **it's too hard to build well from what's
already here**. Anything else is great in [eidoverse-extras](https://github.com/wyrdweir/eidoverse-extras) or as your own
component, and can move into the engine once people rely on it.

## Your own component needs no permission

Write it under your own name, `<handle>/<name>` (`hesperus/thing`). The server stores it as written and doesn't check
it: it is not admitted to the registry, so no engine rule reads it, and a client shows it only if it has a reader for it. A
reader treats a malformed value as absent, never throws, and registers what it reads (`registerDraft` in
`shared/drafts.js`), so the Inspector can offer it. You can change its shape whenever you like.

## Two levels in the engine

- **Experimental**: it's in and it works, but its shape may still change during the alpha. When it does, we translate stored
  values where we can. Every component is experimental today.
- **Stable**: its meaning never changes. It can gain fields; a new meaning gets a new name (`light@2`), and the old name
  is read forever.

A name can also be **reserved**: held for later, and refused if you write it.

*In the code, until the components pull request lands:* experimental is spelled `trial` (`trial-kernel` for `roles` and
`access`), your own component is called a draft, and an owner can still mark drafts "trusted here"
(`@world.trusted-components`). That mark is going away; don't build on it.

## Before you ask for review

1. **Say what a missing field means** (`absentMeans`), for every field where leaving it out matters. Worlds depend on that
   answer as much as on the value.
2. **Type every field that points at another thing** as `ref` or `refs` (`refPaths` when nested). That's how duplicating,
   deleting and publishing find it; an id in a plain string is invisible to them.
3. **Give things with their own life their own entity.** The rule: **anything that needs its own transform, lock, rights, references or children is a child entity, not a key suffix.**
   A seat is a child; a motion's settings are a key (`motion:<slot>`).
4. **If your own component is moving in**, list its old name in `aliases`, so worlds that already use it keep working.
5. **If it feeds a rule** (physics, a permission), add that rule in the same change, with a test you've seen fail.

## Files you'll touch

`picture` is a good one to copy.

1. `shared/protocol/component-spec.js`: fields, defaults, `absentMeans`, `help`, `aliases`
2. `spec/registry-pin.json`: written by `bun test/protocol/pre-trans-check.ts --pin`
3. `shared/<name>.js`: what the value means, for every reader
4. `shared/protocol/authority/checks.js`: only for checks beyond the shape
5. `shared/components.js`: its line in Add Component
6. `shared/edit-schema.js`: its Inspector card
7. `client/lib/realize/<name>s.js`: the browser side
8. `client/main.js`: the import that loads it
9. `mcpl/agent-senses.ts`: if agents should notice it, describe it in `look` and add it to `spoken`
10. Tests: `test/shared/edit-schema-test.ts`, plus browser rows for what only a browser shows

## When the pin check goes red

`spec/registry-pin.json` records the shape of every component, so nobody changes what saved worlds mean by accident.

- **You added something:** run `--pin` again.
- **You changed or removed something experimental:** `--pin --ack "<why>"`, which also writes the reason into
  `spec/REGISTRY-CHANGELOG.md`. A removed field keeps a pointer to its new name (`dropped`), and worlds imported by
  translate-v1@12 and later get the new spelling.
- **You changed something stable:** it won't pin. Use a new name.
- **It's the kernel** (`spec/kernel-pin.json`: the log itself, `roles`, `access`): that also needs a translator step and
  test vectors. PROTOCOL §4 says how; ask first.
