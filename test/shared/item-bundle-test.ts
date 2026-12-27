// test/shared/item-bundle-test.ts — 5 fast -test rows covering Components C-7b:
// 1. `item-save` preserves `copy-of.key` on copied parts, assigns next free `p<n>` in DFS + `born`-asc order,
//    strips `actorId`s, and produces bit-identical `itemHash` across 2 different authors/worlds with random entity IDs.
// 2. `item-place` unpacks with `copy-of`, rebinds internal refs, Copy-Inlines colliding `@world` presets,
//    refuses `keepScripts`/`keepWorldRules` without rights (`rights`), and refuses missing blobs (`needs { missingBlobs }`).
// 3. `license.copy: "no"` on a child part blocks non-owner `item-save` (`rights { blockedBy }`), while
//    `license.copy: "yes"` allows it; `license.train` defaults `"no"`.
// 4. `teleporter` `1/s` latch prevents ping-pong + `spawn-point.checkpoint` updates `@person:<id>/checkpoint.id`.
// 5. `link` refuses non-`https` URL or `url` + `on: "enter"` (`shape`), and `use` returns `doorCard` with `confirmRequired: true`.

import assert from "node:assert/strict";
import { worldOf, request } from "../../shared/protocol/authority.js";
import { sha256 } from "../../shared/protocol/hash.js";
import { jcs } from "../../shared/protocol/fold.js";
import { createPlayStore } from "../../shared/play.js";
import {
  checkSubtreeCopyable,
  computeItemHash,
  INLINED_PRESETS_COMP,
  licenseOf,
} from "../../shared/item-bundle.js";
import {
  checkpointAddress,
  getCheckpointSpawn,
  respawnFor,
  sweepCheckpointsAndTeleporters,
  TELEPORTER_LATCH_MS,
} from "../../shared/teleporter.js";

const AUTHOR_A = "u-aaaaaaaaaaaaaaaaaaaa";
const AUTHOR_B = "u-bbbbbbbbbbbbbbbbbbbb";
const BUILDER = "u-cccccccccccccccccccc";
const VISITOR = "u-dddddddddddddddddddd";

const fakeCustody = {
  operator: () => "ed25519:" + Buffer.alloc(32, 1).toString("base64url"),
  sequencer: () => "ed25519:" + Buffer.alloc(32, 2).toString("base64url"),
};

function makeWorld(name = "c7b-test", owner = AUTHOR_A) {
  let clock = 1_700_000_000_000;
  const blobs = new Map<string, any>();
  const w: any = worldOf({
    name,
    entries: [],
    getBlob: (h: string) => {
      if (!blobs.has(h)) {
        const err: any = new Error(`missing blob ${h}`);
        err.code = "ENOENT";
        throw err;
      }
      return blobs.get(h);
    },
    putBlob: (v: any) => {
      const h = `sha256:${sha256(jcs(v))}`;
      blobs.set(h, v);
      return h;
    },
    writeLine: () => {},
    now: () => clock,
    custody: fakeCustody,
  });
  w.play = createPlayStore();
  w.emitEvent = () => {};
  const init = request(w, owner, "create-world", { title: name });
  assert.equal(init.ok, true, `create-world failed: ${JSON.stringify(init)}`);
  return {
    w,
    blobs,
    call: (verb: string, args: any = {}, actor = owner) => request(w, actor, verb, args),
    advance: (ms: number) => { clock += ms; },
    now: () => clock,
  };
}

let passed = 0;
let failed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    console.log(`ok   ${name}`);
    passed++;
  } catch (e: any) {
    console.error(`FAIL ${name}\n${e?.stack ?? e}`);
    failed++;
  }
}

// 1. item-save: copy-of.key preservation, DFS + born-asc next free p<n>, actorId stripping, bit-identical itemHash
test("1. item-save preserves copy-of.key, assigns DFS+born-asc p<n>, strips actorIds, and yields bit-identical itemHash across authors/worlds", () => {
  const buildLamp = (env: ReturnType<typeof makeWorld>, author: string, rootPos: [number, number, number]) => {
    const rRoot = env.call("create", {
      components: {
        label: "Desk Lamp",
        mesh: { shape: "box", size: [0.3, 0.05, 0.3] },
        transform: { pos: rootPos, q: [0, 0, 0, 1], scale: [1, 1, 1] },
        license: { copy: "yes", train: "no", credit: "Studio" },
      },
    }, author);
    assert.equal(rRoot.ok, true);
    const rootId = rRoot.refs[0].id;

    // First child (born earlier)
    const rArm = env.call("create", {
      components: {
        label: "Arm",
        parent: { to: rootId },
        mesh: { shape: "cylinder", size: [0.04, 0.5, 0.04] },
        transform: { pos: [0, 0.25, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] },
        license: { copy: "yes" },
      },
    }, author);
    assert.equal(rArm.ok, true);
    const armId = rArm.refs[0].id;

    // Second child (born later) with an internal ref (teleporter.to -> armId) and a person actorId (look-at.target -> author)
    const rHead = env.call("create", {
      components: {
        label: "Head",
        parent: { to: rootId },
        mesh: { shape: "sphere", size: [0.12, 0.12, 0.12] },
        transform: { pos: [0, 0.5, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] },
        collider: { enabled: false },
        teleporter: { to: armId },
        "look-at": { target: author },
        license: { copy: "yes" },
      },
    }, author);
    assert.equal(rHead.ok, true);
    const headId = rHead.refs[0].id;

    return { rootId, armId, headId };
  };

  const envA = makeWorld("world-a", AUTHOR_A);
  const lampA = buildLamp(envA, AUTHOR_A, [1, 0, 2]);
  const saveA = envA.call("item-save", { id: lampA.rootId, name: "Lamp A" }, AUTHOR_A);
  assert.equal(saveA.ok, true, JSON.stringify(saveA));
  assert.equal(saveA.recorded, false, "item-save must be ephemeral (recorded: false)");

  const envB = makeWorld("world-b", AUTHOR_B);
  const lampB = buildLamp(envB, AUTHOR_B, [25, 4, -9]);
  const saveB = envB.call("item-save", { id: lampB.rootId, name: "Lamp B" }, AUTHOR_B);
  assert.equal(saveB.ok, true, JSON.stringify(saveB));

  // Different random entity IDs, different authors, different root positions, different note names -> bit-identical itemHash!
  assert.notEqual(lampA.rootId, lampB.rootId);
  assert.equal(saveA.itemHash, saveB.itemHash, "itemHash must be bit-identical across authors/worlds");
  assert.equal(saveA.itemHash, computeItemHash(saveA.itemJson));
  assert.match(saveA.itemHash, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(saveA.itemJson.parts.map((p: any) => p.key), ["p0", "p1", "p2"]);

  // Zero actorIds anywhere in item.json
  const serialized = JSON.stringify(saveA.itemJson);
  assert.equal(serialized.includes(AUTHOR_A), false, "item.json must contain 0 actorIds");
  assert.equal(/u-[a-z2-7]{20}/.test(serialized), false, "item.json must contain no person identity strings");

  // Internal ref (teleporter.to) was rewritten to "p1"
  const headPart = saveA.itemJson.parts.find((p: any) => p.key === "p2");
  assert.equal(headPart.components.teleporter.to, "p1");

  // Now place the item, delete p1 (Arm), add a new child (Shade), and re-save:
  // p0 (root) and p2 (Head) MUST preserve their copy-of.key, and the new child takes the next free key ("p1")!
  const placed = envB.call("item-place", { item: saveA.itemJson, pos: [5, 0, 5] }, AUTHOR_B);
  assert.equal(placed.ok, true, JSON.stringify(placed));
  const placedRoot = placed.id;
  const stB = envB.w.state();
  const placedP1 = Object.keys(stB.entities).find((id) => stB.entities[id].c["copy-of"]?.key === "p1" && stB.entities[id].c.parent?.to === placedRoot);
  const placedP2 = Object.keys(stB.entities).find((id) => stB.entities[id].c["copy-of"]?.key === "p2" && stB.entities[id].c.parent?.to === placedRoot);
  assert.ok(placedP1 && placedP2);

  assert.equal(envB.call("delete", { id: placedP1 }, AUTHOR_B).ok, true);
  const rShade = envB.call("create", {
    components: {
      label: "Shade",
      parent: { to: placedRoot },
      mesh: { shape: "cylinder", size: [0.2, 0.15, 0.2] },
      license: { copy: "yes" },
    },
  }, AUTHOR_B);
  assert.equal(rShade.ok, true);

  const resave = envB.call("item-save", { id: placedRoot }, AUTHOR_B);
  assert.equal(resave.ok, true, JSON.stringify(resave));
  const headAfter = resave.itemJson.parts.find((p: any) => p.components.label === "Head");
  const shadeAfter = resave.itemJson.parts.find((p: any) => p.components.label === "Shade");
  assert.equal(headAfter.key, "p2", "copied part must preserve its copy-of.key ('p2')");
  assert.equal(shadeAfter.key, "p1", "new part must receive the next free p<n> ('p1')");
});

// 2. item-place: copy-of, internal ref rebinding, Copy-Inline colliding @world presets, keepScripts/keepWorldRules rights, missingBlobs
test("2. item-place stamps copy-of, rebinds refs, Copy-Inlines colliding @world presets, gates keepScripts/keepWorldRules, and checks missingBlobs", () => {
  const env = makeWorld("place-world", AUTHOR_A);
  // Give BUILDER builder role with scripts: false and editWorld: false
  env.call("set", { id: "@world", component: `roles:${BUILDER}`, value: { role: "builder", can: { scripts: false, editWorld: false } } }, AUTHOR_A);
  // Give VISITOR basic role (no build)
  env.call("set", { id: "@world", component: `roles:${VISITOR}`, value: { role: "basic" } }, AUTHOR_A);

  // Add a colliding @world preset (namespaced custom preset component on @world)
  env.call("set", { id: "@world", component: "example.org/wood", value: { color: 0x111111 } }, AUTHOR_A);

  const missingHash = `sha256:${"a".repeat(64)}`;
  const scriptBlob = env.blobs.set(
    `sha256:${sha256(jcs({ lang: "js", api: 1, text: "export function onUse(){}" }))}`,
    { lang: "js", api: 1, text: "export function onUse(){}" },
  );
  const scriptHash = [...env.blobs.keys()][0];

  const bundleWithMissingBlob = {
    format: "eidoverse-item",
    v: 1,
    root: "p0",
    parts: [
      { key: "p0", components: { label: "Crate", mesh: { shape: "box", size: [1, 1, 1] }, transform: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] } } },
    ],
    blobs: [{ hash: missingHash, ext: "png", bytes: 123 }],
  };

  // Visitor without build is refused rights
  const noBuild = env.call("item-place", { item: bundleWithMissingBlob }, VISITOR);
  assert.equal(noBuild.ok, false);
  assert.equal(noBuild.refused.code, "rights");

  // Missing blob refuses needs { missingBlobs }
  const miss = env.call("item-place", { item: bundleWithMissingBlob }, BUILDER);
  assert.equal(miss.ok, false);
  assert.equal(miss.refused.code, "needs");
  assert.deepEqual(miss.refused.missingBlobs, [missingHash]);

  // Bundle with script, internal ref, and colliding @world preset
  const richBundle = {
    format: "eidoverse-item",
    v: 1,
    root: "p0",
    parts: [
      {
        key: "p0",
        components: {
          label: "Portal Frame",
          mesh: { shape: "box", size: [1, 2, 0.2] },
          transform: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] },
          teleporter: { to: "p1" },
          "script:tick": { src: scriptHash, scope: { ids: "self", comps: ["label"] }, on: ["use"] },
        },
      },
      {
        key: "p1",
        components: {
          label: "Exit Pad",
          parent: { to: "p0" },
          mesh: { shape: "box", size: [1, 0.1, 1] },
          transform: { pos: [0, 0, 2], q: [0, 0, 0, 1], scale: [1, 1, 1] },
        },
      },
    ],
    presets: {
      "@world.example.org/wood": { color: 0x8b4513 },
    },
    blobs: [{ hash: scriptHash, ext: "json", bytes: 42 }],
  };

  // Builder without scripts permission refused keepScripts: true
  const denyScripts = env.call("item-place", { item: richBundle, keepScripts: true }, BUILDER);
  assert.equal(denyScripts.ok, false);
  assert.equal(denyScripts.refused.code, "rights");

  // Builder without editWorld permission refused keepWorldRules: true
  const denyWorldRules = env.call("item-place", { item: richBundle, keepWorldRules: true }, BUILDER);
  assert.equal(denyWorldRules.ok, false);
  assert.equal(denyWorldRules.refused.code, "rights");

  // Default placement by builder succeeds: strips script:*, stamps copy-of, rebinds teleporter.to, Copy-Inlines colliding preset
  const okPlace = env.call("item-place", { item: richBundle, pos: [3, 0, 4] }, BUILDER);
  assert.equal(okPlace.ok, true, JSON.stringify(okPlace));
  const st = env.w.state();
  const rootEnt = st.entities[okPlace.id];
  assert.ok(rootEnt);
  assert.equal(rootEnt.c["script:tick"], undefined, "scripts must be stripped when keepScripts is not true");
  assert.deepEqual(rootEnt.c["copy-of"], { from: computeItemHash(richBundle), key: "p0" });
  const childId = rootEnt.c.teleporter.to;
  assert.ok(childId && childId !== "p1" && st.entities[childId], "internal ref teleporter.to must be rebound to minted child ID");
  assert.deepEqual(st.entities[childId].c["copy-of"], { from: computeItemHash(richBundle), key: "p1" });
  assert.deepEqual(rootEnt.c[INLINED_PRESETS_COMP]["example.org/wood"], { color: 0x8b4513 }, "colliding @world preset must be Copy-Inlined onto root");
  assert.deepEqual(st.entities["@world"].c["example.org/wood"], { color: 0x111111 }, "@world preset must remain untouched");
});

// 3. license.copy: "no" on a child part blocks non-owner item-save (rights { blockedBy }), "yes" allows it; license.train defaults "no"
test("3. license.copy: 'no' on a child blocks non-owner item-save (rights { blockedBy }), 'yes' allows it, and license.train defaults 'no'", () => {
  const env = makeWorld("license-world", AUTHOR_A);
  env.call("set", { id: "@world", component: `roles:${BUILDER}`, value: { role: "builder" } }, AUTHOR_A);

  const rRoot = env.call("create", {
    components: {
      label: "Table",
      mesh: { shape: "box", size: [1, 0.1, 1] },
      license: { copy: "yes" },
    },
  }, AUTHOR_A);
  const rootId = rRoot.refs[0].id;

  // Verify license.train defaults to "no"
  assert.equal(licenseOf(env.w.state().entities[rootId].c).train, "no");
  assert.equal(licenseOf({}).copy, "no");
  assert.equal(licenseOf({}).train, "no");

  // Child with license.copy: "no" (explicit)
  const rLeg = env.call("create", {
    components: {
      label: "Secret Leg",
      parent: { to: rootId },
      mesh: { shape: "box", size: [0.1, 0.8, 0.1] },
      license: { copy: "no" },
    },
  }, AUTHOR_A);
  const legId = rLeg.refs[0].id;

  // Non-owner (BUILDER) is blocked by legId
  const blocked = env.call("item-save", { id: rootId }, BUILDER);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.refused.code, "rights");
  assert.equal(blocked.refused.blockedBy, legId);

  // Direct helper check matches
  const direct = checkSubtreeCopyable(env.w, rootId, BUILDER);
  assert.equal(direct.ok, false);
  assert.equal(direct.blockedBy, legId);

  // Owner (AUTHOR_A) can still save their own creation
  const ownerSave = env.call("item-save", { id: rootId }, AUTHOR_A);
  assert.equal(ownerSave.ok, true);

  // Flip child to license.copy: "yes" -> non-owner can now save!
  assert.equal(env.call("set", { id: legId, component: "license", value: { copy: "yes" } }, AUTHOR_A).ok, true);
  const allowed = env.call("item-save", { id: rootId }, BUILDER);
  assert.equal(allowed.ok, true, JSON.stringify(allowed));
  assert.equal(allowed.noteJson.license.train, "no");
});

// 4. teleporter 1/s latch prevents ping-pong + spawn-point.checkpoint updates @person:<id>/checkpoint.id
test("4. teleporter 1/s latch prevents ping-pong and spawn-point.checkpoint updates @person:<id>/checkpoint.id", () => {
  const env = makeWorld("tp-world", AUTHOR_A);
  env.call("set", { id: "@world", component: `roles:${VISITOR}`, value: { role: "basic" } }, AUTHOR_A);

  // Create two paired on: "enter" teleporters A <-> B
  const rA = env.call("create", {
    components: {
      label: "Pad A",
      transform: { pos: [0, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] },
      zone: { shape: "sphere", radius: 1.5 },
    },
  }, AUTHOR_A);
  const padA = rA.refs[0].id;

  const rB = env.call("create", {
    components: {
      label: "Pad B",
      transform: { pos: [20, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] },
      zone: { shape: "sphere", radius: 1.5 },
      teleporter: { to: padA, on: "enter", transition: "blink" },
    },
  }, AUTHOR_A);
  const padB = rB.refs[0].id;
  assert.equal(env.call("set", { id: padA, component: "teleporter", value: { to: padB, on: "enter", transition: "instant" } }, AUTHOR_A).ok, true);

  // Step into Pad A at t=0 -> teleports to Pad B [20, 0, 0]
  const s1 = sweepCheckpointsAndTeleporters(env.w, env.now(), [{ id: VISITOR, at: [0, 0, 0] }]);
  assert.equal(s1.teleports.length, 1);
  assert.deepEqual(s1.teleports[0].teleport.pos, [20, 0, 0]);
  assert.equal(s1.teleports[0].teleport.transition, "instant");

  // Immediately standing on Pad B (100 ms later) MUST NOT ping-pong back to Pad A!
  env.advance(100);
  const s2 = sweepCheckpointsAndTeleporters(env.w, env.now(), [{ id: VISITOR, at: [20, 0, 0] }]);
  assert.equal(s2.teleports.length, 0, "paired teleporter must not ping-pong within 1/s latch");

  // After 1000 ms, Pad B can fire back to Pad A
  env.advance(TELEPORTER_LATCH_MS);
  const s3 = sweepCheckpointsAndTeleporters(env.w, env.now(), [{ id: VISITOR, at: [20, 0, 0] }]);
  assert.equal(s3.teleports.length, 1);
  assert.deepEqual(s3.teleports[0].teleport.pos, [0, 0, 0]);

  // Also verify on: "use" teleporter returns { teleport } in REPLY
  const rUseTp = env.call("create", {
    components: {
      label: "Button Teleporter",
      transform: { pos: [5, 0, 0], q: [0, 0, 0, 1], scale: [1, 1, 1] },
      teleporter: { to: padB, on: "use", keepFacing: true, transition: "blink" },
    },
  }, AUTHOR_A);
  const useTpId = rUseTp.refs[0].id;
  const u1 = env.call("use", { id: useTpId }, VISITOR);
  assert.equal(u1.ok, true, JSON.stringify(u1));
  assert.deepEqual(u1.teleport, { pos: [20, 0, 0], transition: "blink" });

  // Spawn-point checkpoint updates @person:<id>/checkpoint.id (keep: "live")
  const rCp = env.call("create", {
    components: {
      label: "Checkpoint 1",
      transform: { pos: [10, 2, -5], q: [0, 0, 0, 1], scale: [1, 1, 1] },
      "spawn-point": { title: "CP1", radius: 3, priority: 5, checkpoint: true },
    },
  }, AUTHOR_A);
  const cpId = rCp.refs[0].id;

  const sCp = sweepCheckpointsAndTeleporters(env.w, env.now(), [{ id: VISITOR, at: [11, 2, -5] }]);
  assert.equal(sCp.checkpoints.length, 1);
  assert.equal(sCp.checkpoints[0].address, checkpointAddress(VISITOR));
  assert.equal(env.w.play.get(checkpointAddress(VISITOR), VISITOR)?.value, cpId);
  const respawn = respawnFor(env.w.state(), env.w.play, VISITOR);
  assert.equal(respawn?.id, cpId);
  assert.deepEqual(respawn?.pos, [10, 2, -5]);
  assert.equal(getCheckpointSpawn(env.w.state(), env.w.play, VISITOR)?.id, cpId);
});

// 5. link refuses non-https URL or url + on: "enter" (shape), and use returns doorCard with confirmRequired: true
test("5. link refuses non-https URL or url + on: 'enter' (shape), and use returns doorCard with confirmRequired: true", () => {
  const env = makeWorld("link-world", AUTHOR_A);
  env.call("set", { id: "@world", component: `roles:${VISITOR}`, value: { role: "basic" } }, AUTHOR_A);

  const rDoor = env.call("create", {
    components: {
      label: "Portal Door",
      mesh: { shape: "box", size: [1, 2, 0.2] },
    },
  }, AUTHOR_A);
  const doorId = rDoor.refs[0].id;

  // Non-https url refused with shape
  const badHttp = env.call("set", { id: doorId, component: "link", value: { url: "http://example.org", title: "Insecure" } }, AUTHOR_A);
  assert.equal(badHttp.ok, false);
  assert.equal(badHttp.refused.code, "shape");

  // Non-https server refused with shape
  const badServer = env.call("set", { id: doorId, component: "link", value: { world: "hub", server: "http://worlds.example.org" } }, AUTHOR_A);
  assert.equal(badServer.ok, false);
  assert.equal(badServer.refused.code, "shape");

  // External url + on: "enter" refused with shape
  const badEnter = env.call("set", { id: doorId, component: "link", value: { url: "https://example.org", on: "enter" } }, AUTHOR_A);
  assert.equal(badEnter.ok, false);
  assert.equal(badEnter.refused.code, "shape");

  // Valid https link succeeds and use returns doorCard with confirmRequired: true
  const okSet = env.call("set", {
    id: doorId,
    component: "link",
    value: { world: "commons", server: "https://worlds.example.org", spawn: "plaza", title: "Go to Commons" },
  }, AUTHOR_A);
  assert.equal(okSet.ok, true, JSON.stringify(okSet));

  const useRes = env.call("use", { id: doorId }, VISITOR);
  assert.equal(useRes.ok, true, JSON.stringify(useRes));
  assert.equal(useRes.recorded, false);
  assert.deepEqual(useRes.doorCard, {
    world: "commons",
    server: "https://worlds.example.org",
    spawn: "plaza",
    title: "Go to Commons",
    confirmRequired: true,
  });
});

console.log(`[item-bundle] ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
