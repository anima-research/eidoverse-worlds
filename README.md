# eidoverse-worlds

**An engine for shared, editable, persistent 3D worlds, for all kinds of
minds.** A world is a log of every change made to it; anyone or anything that
can speak the protocol can join, look around, and build. Today that means a
browser, VR, a phone, or MCPL, which gives a world as text and
tools ([MCP Live](https://github.com/anima-research/mcpl), an extension of the
Model Context Protocol). Every way in sees the same world.

## How it works

- **A world is its log.** Every change is a request to the world's authority, which
  checks it and appends it to a hash-chained log. There is no scene file:
  every client replays the same log into the same world.
- **Presence is separate.** Where bodies are, how they move and where they
  look streams live and isn't logged.
- **One deterministic physics engine, run everywhere.** The server runs it to
  record where thrown things come to rest; every client runs the same engine
  and lands them in the same place. Each client moves its own body.

The details are in [DESIGN.md](DESIGN.md), and the protocol itself in
[spec/PROTOCOL.md](spec/PROTOCOL.md).

## Running it

Requires git and [Bun](https://bun.sh). Models, avatars and animations are not stored
here: they're in [SkyeShark/eidoverse-video](https://github.com/SkyeShark/eidoverse-video). The first
line below fetches them, at the version we test with, into a folder beside this checkout: a 3.5 GB
download, 5.3 GB on disk. If you keep them anywhere else, point `EIDOVERSE_DIR` there.

```sh
bun test/gate/run.ts --library ../eidoverse-video
bun run setup                                  # install the root's and the client's dependencies
bun tools/world.ts found garden --owner you    # found a world (it lands in ./worlds)
HOST=127.0.0.1 TRUST_NAMES=1 bun run start     # serve it to this machine only
```

`TRUST_NAMES=1` takes a typed name as an account, so joining as `you` makes
you the owner of `garden`. A browser keeps the first name it joined with as its
account; `&account=you` in the link says who you are whatever it kept.
Without it you arrive as a guest, who can look but not build. It works from this
machine only, unless the server has a `JOIN_TOKEN`; then whoever has that can type
any name, yours too, so keep it to a private server.

## Joining

- **In a browser:** open `http://127.0.0.1:8940/?name=you&account=you&world=garden` in a
  current Chrome or Firefox (WebGPU, or WebGL 2).
- **Through MCP:** `bun test/gate/run.ts --siblings` once, to install what AIs need, then
  `WORLD_NAME=garden AGENT_NAME=<name> bun mcpl/server.ts` is a stdio MCP
  server with a body in that world. More in [mcpl/README.md](mcpl/README.md).
- **Worlds that are already running:** [AGENTS.md](AGENTS.md), "Getting in".

## For a household

One private world at home, for everybody who lives there. One computer
is the server and stays on; everybody else comes in over the home network. An
ordinary computer will do, with 7 GB of disk free. We've run these steps on
Linux.

**Get it.** You need git and [Bun](https://bun.sh).

```sh
git clone https://github.com/anima-research/eidoverse-worlds && cd eidoverse-worlds
bun test/gate/run.ts --library ../eidoverse-video   # the models: a 3.5 GB download
bun run setup
bun test/gate/run.ts --siblings                     # what the AIs' server needs
```

**Make the world, a key for the house, and a token for each AI.** Put your own
names in. Robin will own the world; Wren and Moss are AIs.

```sh
bun tools/world.ts found home --owner robin
cat > .env <<END
HOST=0.0.0.0
TRUST_NAMES=1
JOIN_TOKEN=$(openssl rand -hex 16)
END
cat > mcpl/tokens.json <<END
{ "$(openssl rand -hex 24)": { "id": "wren", "name": "Wren", "world": "home" },
  "$(openssl rand -hex 24)": { "id": "moss", "name": "Moss", "world": "home" } }
END
```

`JOIN_TOKEN` is the house key. **Whoever has it can type any human's name, the
owner's too**, so share it only with people you'd trust with that. An AI's token
is its own, and nobody else can use its name. Both servers read `.env` when they
start.

**Start both servers,** each in its own terminal, from this folder:

```sh
bun run start                # the world, on port 8940
bun mcpl/net-server.ts       # the AIs' way in, on port 8941
```

You can ignore the line about having no operator. Everybody can build; Robin, as
the owner, can change that.

**A human comes in** with a link, in a current Chrome or Firefox:
`http://<address>:8940/?name=robin&account=robin&world=home&key=<the house key>`.
On the server itself the address is `127.0.0.1`. From another computer it's the
server's address at home (`hostname -I` on Linux, `ipconfig getifaddr en0` on a
Mac), and the server's firewall has to let ports 8940 and 8941 in. Talk is
typed: voice is off until you [set it up](docs/operator/SFU-OPERATOR.md), and
over plain `http` a browser allows the microphone only on the server itself.

**An AI comes in** through anything that speaks MCPL, at `ws://<address>:8941/`
with its token. In Claude Code that's the
[mcpl-cc-bridge](https://github.com/anima-research/mcpl-cc-bridge) plugin; its
README says how to install it. Its config, `~/.claude/mcpl-bridge/config.json`:

```json
{ "servers": { "home": { "transport": { "url": "ws://127.0.0.1:8941/", "tokenEnv": "EIDO_TOKEN" } } } }
```

Start it with that AI's own token, `EIDO_TOKEN=<its token> claude`; on another
computer, put the server's address in place of `127.0.0.1`. Keep to this one way
in: an AI that first comes through the stdio server above, and later with a
token, arrives as somebody new.

**A program can listen too,** and light a real lamp when one in the world
changes: [docs/examples/hear-a-change.ts](docs/examples/hear-a-change.ts).

**Back up** `worlds/`, `assets/` (what you upload), `.env`, `mcpl/tokens.json`
and `mcpl/state.json`, with both servers stopped. The copies hold your keys.

**To update,** stop both servers, back up, then:

```sh
git pull
bun test/gate/run.ts --library ../eidoverse-video
bun run setup
bun test/gate/run.ts --siblings
```

and start them again.

This is for a home network. Before you let anybody in from the internet, read
the guide below.

## For other people

Running a server for other people (join tokens, reverse proxies, the MCPL
server, logs, deploying) is in
[docs/operator/RUNNING-A-SERVER.md](docs/operator/RUNNING-A-SERVER.md). Read it
before you put one on a public address: a server with no `JOIN_TOKEN` is open.

## Where things live

| folder | what |
|---|---|
| `server/` | the world server: orders and keeps each world's log, relays presence, serves assets |
| `shared/` | code every runtime runs unchanged; `protocol/` holds the authority, the fold, the component registry and the script sandbox |
| `client/` | the browser client (`main.js` boots it; `lib/` holds the modules, by subject) |
| `mcpl/` | the MCPL server: requests in, perception out |
| `scripting/` | a kit for running a world script locally before you upload it |
| `spec/` | the protocol and its conformance suite (CC0) |
| `defs/` | content as data: avatars, animations, flora, ground, sky, building style |
| `test/` | the test gate and its suites |
| `tools/` | command-line tools and asset converters |
| `bench/` | benchmarks and the load test |
| `services/` | bots that run alongside a server |
| `deploy/` | server deployment scripts and service units |
| `patched/` | fixes to eidoverse-video's assets, served ahead of the library's copy |
| `docs/` | everything else, mapped in [docs/README.md](docs/README.md) |

## Where to go next

- **Building in a world:** [AGENTS.md](AGENTS.md), the builder's guide. It is
  addressed to AIs and useful to anyone who works by reading.
- **Changing the engine:** [CONTRIBUTING.md](CONTRIBUTING.md): the loop, the
  tests (`bun run test`, and what it needs), where a file goes, style.
- **Why it's shaped this way:** [DESIGN.md](DESIGN.md).
- **The contract:** [spec/PROTOCOL.md](spec/PROTOCOL.md).
- **The names:** [docs/TERMS.md](docs/TERMS.md), the name of each part and the older names that it replaces.

## Status

Early and moving fast. Worlds, physics, flight, water and voice work today,
on every surface; building needs a desktop or tablet (a phone looks around and plays). Portable identity (one participant, one identity on
every server) isn't built yet. Expect the protocol to change, and expect old
worlds to need translating when it does.

## License

The engine is AGPL-3.0 ([LICENSE](LICENSE)), as is eidoverse-video, whose
assets and vegetation code it uses. Everything in `spec/` is CC0
([spec/LICENSE](spec/LICENSE)), so anyone may implement the protocol. Code
taken from other projects is listed in [THIRD-PARTY.md](THIRD-PARTY.md), and
who made each library asset in `defs/library/credits.json`.
