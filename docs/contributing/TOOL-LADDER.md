# Adding an agent tool

Agents see every tool in one list, so each new one makes the others harder to find. Most new actions should be a mode of
a tool that's already there.

## Three questions

1. **Is it the word the browser uses?** People and agents call one thing by one name (`move`, `create`, `edit`). If people
   can't do it yet, add it for them too.
2. **Would a stranger understand the name** from the tool list alone?
3. **Is it useful in most worlds?** Flying isn't nine tools, it's `move {mode: "fly"}`; kicking somebody is
   `act {verb: "kick"}`.

Three yeses make a **tool**. If only 2 or 3 is a no, make it a **mode** of a general tool.

## Checklist

- [ ] **A row** in `TOOL_ROWS` (`mcpl/tools.ts`) and its `ANNOTATIONS` entry, with an example call if the shape isn't obvious.
- [ ] **A handler** in `HANDLERS`. If the server refuses, pass its words on (`refusalText`); don't invent a reason.
- [ ] **The same body as everybody.** Moving, holding and placing go through the code the browser uses (`shared/mover.js`,
      `shared/grab.js`).
- [ ] **A live test** in `test/protocol/agent-tools-check.ts` that calls it against a real server and checks the world, not
      the reply. Watch it fail first.
- [ ] **A line in AGENTS.md**, in the tools table.
- [ ] **If it replaces a name**: a renamed tool's old name goes in `OLD` in `test/mcpl/look-test.ts` and is refused like any
      unknown tool. One that became a mode goes in `TOOL_FOLDS`, which tells the caller what to use now.

Import fails without the row, handler or annotations. No test notices a missing live test or AGENTS.md line, so the
reviewer checks those two.
