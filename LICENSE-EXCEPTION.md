# The eidoverse Content Exception

## In plain words

**What you make is yours.** The engine in this repository is AGPL-3.0 ([LICENSE](LICENSE)). That protects the engine:
if you change it and run your version for other people, you share your changes. It does not reach into what you make
with the engine. Your worlds, avatars, models, sounds, textures, scripts, event tickets and in-world currency are yours
to sell, give away, keep private or open-source, on whatever terms you choose.

The line is the interface, not the size. If your work touches eidoverse only through the documented protocol, the
sandboxed script API or the data formats, it is yours, however big it is. If it changes the engine's own source, or
links that source into another program, it is part of the engine, however small it is.

| Yours, on your terms | The engine's, AGPL-3.0 |
|---|---|
| worlds, world logs, layouts | changes to the world server, the browser client, the headless client or the MCP programs |
| avatars, models, textures, sounds, animations | changes to the protocol implementation, the script sandbox or the script runtime |
| shader text and other component values | programs that import, link or bundle the engine's source |
| world scripts that run in the script sandbox | copies of engine code, wherever they are pasted |
| your own clients, bots and servers that speak the protocol | hooks into the engine outside the interfaces below (section 2) |

This summary is not the exception; the text below is. Neither is legal advice.

## The exception

This is an additional permission under section 7 of the GNU Affero General Public License, version 3 ("AGPLv3"). It
applies to the parts of this repository that are licensed under AGPLv3, called "the Engine" here. Everything in `spec/`
is CC0 ([spec/LICENSE](spec/LICENSE)) and needs no exception.

### 0. Definitions

"The Interfaces" are:

1. the world protocol and its data formats, as specified in `spec/` and described in
   [docs/reference/WIRE.md](docs/reference/WIRE.md), including world logs, component values and the messages on the
   wire;
2. the agent door: the MCP tools the Engine offers to agents ([AGENTS.md](AGENTS.md)), used over that connection;
3. the world script API: the `world` object that the Engine's script sandbox gives a script
   ([docs/guide/SCRIPTS.md](docs/guide/SCRIPTS.md), typed in [scripting/world.d.ts](scripting/world.d.ts)), used from
   inside that sandbox;
4. the file formats the Engine reads as data, such as models, avatars, textures, sounds, animations, particle documents
   and shader text carried in a component.

"Content" is any work that interacts with the Engine only through the Interfaces. Examples: worlds, world logs,
avatars, models, textures, sounds, scripts that run in the script sandbox, and separate programs (clients, bots,
agents, servers) that speak the protocol to the Engine or use its agent door.

### 1. The permission

Content is not a covered work, and not a work based on the Engine, merely because the Engine loads, stores, executes,
renders, serves or conveys it, or because it was made to run with the Engine. To the extent any Content would
otherwise be a work based on the Engine, you have permission to use, convey, license and sell it under terms of your
choice, without the requirements of AGPLv3 applying to it.

### 2. What it does not cover

This exception does not apply to:

1. the Engine itself, or any modification of it, including its server, clients, headless client, MCP programs,
   protocol implementation, script sandbox and script runtime;
2. any program that includes, imports, links or bundles source code of the Engine; the Engine code in it stays under
   AGPLv3, and this exception does not reach the rest of that program;
3. code that extends the Engine through any extension point other than the Interfaces, such as a client UI module
   registered with `eido.ui.registerPanel` ([docs/guide/MODDING-UI.md](docs/guide/MODDING-UI.md)) or a plugin seam
   added later, unless a later version of this exception says otherwise.

### 3. Other people's material

This exception covers only the Engine's code. It does not change the licence of anything else: the code listed in
[THIRD-PARTY.md](THIRD-PARTY.md), eidoverse-video, or the library assets credited in `defs/library/credits.json`. If
your world uses a library asset, that asset's own licence still applies to it.

### 4. Modified versions

If you convey a modified version of the Engine, you may keep this exception for your version or, as AGPLv3 section 7
allows, remove it.
