// hidden-test — who one viewer hid (shared/hidden.js): kept by identity, so a new name doesn't shed it and an old name doesn't
// pass it on. The wiring is remotes-lifecycle (browser) and mention-delivery (an agent's door).
//   BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/shared/hidden-test.ts
import { makeHidden, plainPose, GUEST_MS } from "../../shared/hidden.js";
import { suite } from "../gate/suite.ts";
const S = suite("hidden");
const here = new Map<string, string>();
let disk: any = null, t = 1_000_000;
const open = () => makeHidden({ load: () => JSON.parse(JSON.stringify(disk)), save: (o: any) => { disk = JSON.parse(JSON.stringify(o)); }, idOf: (n: string) => here.get(n) ?? null, now: () => t });

let h = open();
here.set("Rook", "u-rook"); here.set("Wren", "u-wren");
h.set("u-rook", "hide", true, { name: "Rook" });
// each row: what changed since Rook was hidden, a name, and whether the person wearing it now is the hidden one
const names: [string, () => void, string, boolean][] = [
  ["nothing: Rook", () => {}, "Rook", true],
  ["nothing: Wren", () => {}, "Wren", false],
  ["Rook took the name Finch", () => { here.delete("Rook"); here.set("Finch", "u-rook"); }, "Finch", true],
  ["someone new took the name Rook", () => { here.set("Rook", "u-other"); }, "Rook", false],
  ["everyone named Rook left: an old line by Rook", () => { here.delete("Rook"); here.delete("Finch"); }, "Rook", true],
];
const wrong = names.filter(([, change, name, want]) => { change(); h = open(); return h.isHidden(name) !== want; }).map(([what]) => what);
S.check("hidden goes by identity through a rename, a namesake and a reload", !wrong.length, wrong);

h.set("u-g1", "hide", true, { name: "guest-a", guest: true, session: "page-1" });
h.meet("u-g2", "page-2"); const stranger = h.isHidden("u-g2");
h.meet("u-g3", "page-1");
S.check("a hidden guest who reconnects from the same page is still hidden; a guest from another page isn't", !stranger && h.isHidden("u-g3") && !h.isHidden("u-g1"));
t += GUEST_MS; h = open();
S.check("a guest's record ends after a day; an account's doesn't", !h.isHidden("u-g3") && h.isHidden("u-rook"), disk);

h.set("u-wren", "mute", true, { name: "Wren" });
S.check("muted isn't hidden, and hidden is also unheard", h.isMuted("u-wren") && !h.isHidden("u-wren") && h.isMuted("u-rook"));

const from = (type: string, o: any = {}) => h.drops({ type, byActor: "u-rook", ...o });
S.check("a kind of message this file has never heard of is dropped from someone hidden, and not from someone muted or from nobody",
  from("hologram") && !from("hologram", { byActor: "u-wren" }) && !h.drops({ type: "hologram" }) && ["arrive", "presence", "drive"].every((t) => !from(t)));

const kept = plainPose({ p: [1, 0, 2], yaw: 1, clip: "rude-dance", speed: 0, anim: "wave", pose: { hips: [0, 0, 0, 1] }, scale: 4, plateY: 3, xr: { h: [0, 0, 0, 1] }, reach: { leftHand: {} }, pins: [], wingsFolded: false });
S.check("a hidden person's pose keeps where they are and nothing they shaped", JSON.stringify(kept) === JSON.stringify({ p: [1, 0, 2], yaw: 1, speed: 0, clip: "idle" }), kept);
S.done();
