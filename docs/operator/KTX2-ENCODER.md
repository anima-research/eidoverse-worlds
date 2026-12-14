# Getting a KTX2 encoder (toktx/ktx)

The §20 texture pipeline needs KTX-Software's `toktx` (or `ktx`) CLI to
build compressed variants. It is strictly optional: without it the server
boots, logs one line, skips the sweep, and builds nothing new: it serves what
is already in `assets/opt/` (an earlier variant, a store-min shadow), else the
original — see
`server/optimize.ts` (exit 3) and `server/upload.ts`.

Homebrew does **not** carry it (we said `brew install ktx` in a few places
before checking — it doesn't exist). The source is the official release:
https://github.com/KhronosGroup/KTX-Software/releases (v4.4.2 verified).

## macOS, Apple Silicon — WITHOUT Rosetta

The `Darwin-arm64.pkg`'s payload is fully native arm64 (verified: every
binary and dylib carries the arm64 Mach-O header), but its installer
metadata is missing `hostArchitectures="arm64"`, so macOS Installer wrongly
demands Rosetta. Skip the installer entirely:

```sh
cd ~/Downloads
pkgutil --expand-full KTX-Software-4.4.2-Darwin-arm64.pkg ktx-expand
mkdir -p ~/ktx-tools
cp -R ktx-expand/KTX-Software-4.4.2-Darwin-arm64-tools.pkg/Payload/usr/local/bin ~/ktx-tools/bin
cp -R ktx-expand/KTX-Software-4.4.2-Darwin-arm64-library.pkg/Payload/usr/local/lib ~/ktx-tools/lib
xattr -dr com.apple.quarantine ~/ktx-tools
~/ktx-tools/bin/toktx --version     # toktx v4.4.2
```

The `bin/` + `lib/` sibling layout is load-bearing: the tools link
`@rpath/libktx.4.dylib` with an `@executable_path/../lib` rpath. If
Gatekeeper still refuses ("killed"): `codesign --force --sign - ~/ktx-tools/bin/*`.

Then run the world server with:

```sh
KTX2_TOKTX=~/ktx-tools/bin/toktx bun server/server.ts
```

## Windows — portable, no install

The NSIS installer extracts with 7-Zip:

```sh
curl -LO https://github.com/KhronosGroup/KTX-Software/releases/download/v4.4.2/KTX-Software-4.4.2-Windows-x64.exe
7z x -oktx KTX-Software-4.4.2-Windows-x64.exe
# binaries at ktx/bin/toktx.exe — point KTX2_TOKTX at it
```

## Linux (the Anima Labs server is Ubuntu) — the .deb, or portable

The release ships `Linux-x86_64` as `.deb`, `.rpm` and `.tar.bz2`. The .deb
puts `toktx` and `ktx` on PATH, which is all the probe needs:

```sh
curl -LO https://github.com/KhronosGroup/KTX-Software/releases/download/v4.4.2/KTX-Software-4.4.2-Linux-x86_64.deb
sudo apt install ./KTX-Software-4.4.2-Linux-x86_64.deb
toktx --version                    # toktx v4.4.2
```

Portable, no root: `tar xjf KTX-Software-4.4.2-Linux-x86_64.tar.bz2` and
point `KTX2_TOKTX` at `<extracted>/bin/toktx` (the `bin/` + `lib/` sibling
layout is load-bearing here too — the tools find `libktx` by rpath).

Under systemd the world server's PATH is not your shell's (the same reason
upload.ts spawns `process.execPath` and not `bun`), and it can't see `/home` (a portable copy there, or
`~/.local/ktx`, goes to `/opt` or `/usr/local` first): put `Environment=KTX2_TOKTX=/usr/bin/toktx` in a drop-in
(`sudo systemctl edit eidoverse`, which deploys leave alone), or the boot sweep logs
`no encoder` and no new variant is built: a `?ktx2=<key>` answer (the key `/version` publishes) is a variant already in
`assets/opt/` if there is one, else webp. So a KTX2 answer doesn't show the encoder is on PATH now. That is the state of the Anima Labs server (eidoverse.animalabs.ai)
as of 2026-08-24 — verified from outside: every library and store
model fetched with `?ktx2=1` (that day's key) came back `EXT_texture_webp`, none
`KHR_texture_basisu`. The §20 arc is built and dormant there until this
lands.

## Either platform

The negotiation key a client sends (`?ktx2=<key>`) is a generation, defined
once in `shared/ktx2.js` and **published by the running world server on
`/version`** (`ktx2Key`, no-store). The browser uses only what `/version`
handed it — never the served file: in the `git pull` → restart window the old
process serves the new file, and a client that read the key off disk asked a
server that did not know it and got pinned (the =2 collision, 2026-08-24).
No key on `/version` (an older world server) means the client does not negotiate
at all, which is always safe. Bump the key when a flagged answer has been
served with the wrong caching — the old key's cache entries are simply never
asked for again (a purge cannot reach browsers). The fall-through answer under
the current key is served `no-cache` until a variant exists, then the variant
is served short-lived with a validator (`VARIANT_CC` in `server/routes.ts`),
since a variant can be rebuilt in place.

`KTX2_TOKTX` may point at either `toktx` or the newer `ktx` binary — the
probe (`findKtx2Encoder`) detects which by name. Without the env it also
checks PATH for both. The sweep runs once per boot, serial, ~5-30s per
model; variants land in `assets/opt/` beside the paths they shadow.

If `KTX2_TOKTX` is a wrapper script on Linux or macOS, it must `exec` the
encoder (`exec /path/to/toktx "$@"`). When a pass is stopped (its server
exits, or its child timeout runs out), the optimizer kills the process it
started, so a wrapper that waits on toktx instead of exec'ing it dies
and leaves toktx encoding. On Windows a `toktx.cmd` wrapper is fine: the
stop kills its whole tree.
