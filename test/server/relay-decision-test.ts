// Incarnation and consent rules (#104 amendments 2, 3), pinned headless; the eight refusal branches (amendment 1) are one
// table in test/server/sfu-adapter-test.ts. bun test/server/relay-decision-test.ts
import { relayIdentity, parseRelayIdentity, nextIncarnation,
  subscriptionActive, applyConsentUpdate,
} from "../../server/relay-decision.ts";
import { bootIncarnation } from "../../server/transport.ts";
import { scratch } from "../gate/common.ts";
import { readFileSync, rmSync } from "node:fs";
import { suite } from "../gate/suite.ts";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const S = suite("relay-decision");
const t = (name: string, got: unknown, want: unknown) => S.check(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);

// the eight refusal branches: one table through admitParticipant AND admitSfuLeg in test/server/sfu-adapter-test.ts

// ── identity carries the generation ─────────────────────────────────────────
t("relayIdentity embeds gen", relayIdentity("hesperus", 413), "hesperus#g413");
t("parse round-trips", parseRelayIdentity("hesperus#g413"), { id: "hesperus", mediaGen: 413 });
t("parse survives # in id", parseRelayIdentity("a#b#g7"), { id: "a#b", mediaGen: 7 });
t("parse refuses genless", parseRelayIdentity("hesperus"), null);

// ── incarnation (amendment 2) ───────────────────────────────────────────────
t("first incarnation", nextIncarnation(null, "abc"), "i1-abc");
t("advance past prev", nextIncarnation("i7-old", "new"), "i8-new");
// the boot itself (transport.ts bootIncarnation): a restart that lost its file starts at i1 again, so only the boot's fresh
// entropy keeps it from equalling the incarnation the lost file held (#333 backlog G4-185)
{
  const dir = scratch("relay-incarnation"), file = join(dir, "relay-incarnation");
  const first = bootIncarnation(dir), second = bootIncarnation(dir);
  t("a boot with its file advances it", [/^i1-/.test(first), /^i2-/.test(second), readFileSync(file, "utf8")], [true, true, second]);
  rmSync(file);
  const lost = bootIncarnation(dir);
  t("lost-file restart cannot equal prev (the boot's entropy differs)", [/^i1-/.test(lost), lost !== first], [true, true]);
}
{
  const dir = fs.mkdtempSync(join(tmpdir(), "incarnation-")), file = join(dir, "relay-incarnation");
  const real = fs.fsyncSync, synced: string[] = [];
  (fs as any).fsyncSync = (fd: number) => { let p = "?"; try { p = fs.readlinkSync(`/proc/self/fd/${fd}`); } catch { } synced.push(p === dir && fs.existsSync(`${file}.tmp`) ? "dir, before the rename" : p); return real(fd); };
  try {
    const a = bootIncarnation(dir), b = bootIncarnation(dir);
    t("boot advances the kept incarnation", [fs.readFileSync(file, "utf8"), /^i2-/.test(b), /^i1-/.test(a)], [b, true, true]);
    const named = !synced.includes("?");
    S.check("G2-076 the advance is fsynced: the temp before its rename, the directory after it",
      named ? synced.filter((p) => p === `${file}.tmp`).length === 2 && (process.platform === "win32" || synced.filter((p) => p === dir).length === 2)
        : synced.length >= 2 * (process.platform === "win32" ? 1 : 2), synced);
  } finally { (fs as any).fsyncSync = real; fs.rmSync(dir, { recursive: true, force: true }); }
}
{
  const base = fs.mkdtempSync(join(tmpdir(), "incarnation-mk-")), missing = join(base, "no", "such");
  let threw = false; try { bootIncarnation(missing); } catch { threw = true; }
  S.check("a missing RELAY_STATE_DIR still refuses the boot, and is not made", threw && !fs.existsSync(join(base, "no")), { threw });
  fs.rmSync(base, { recursive: true, force: true });
}

// ── audibility: three independent states (amendment 3) ──────────────────────
t("no consent → inactive (fail closed)",
  subscriptionActive({ listenerConsent: false, moderatorMuted: false }), false);
t("consent alone → active",
  subscriptionActive({ listenerConsent: true, moderatorMuted: false }), true);
t("moderator mute beats consent",
  subscriptionActive({ listenerConsent: true, moderatorMuted: true }), false);

// ── consent updates: gen-bound, idempotent, reconnect never broadens ────────
{
  const m = new Map<string, { gen: number; consent: boolean }>();
  t("fresh consent applies", applyConsentUpdate(m, "listener-a", 500, true), { changed: true });
  t("repeat is idempotent", applyConsentUpdate(m, "listener-a", 500, true),
    { changed: false, reason: "idempotent" });
  t("stale generation cannot apply", applyConsentUpdate(m, "listener-a", 499, true),
    { changed: false, reason: "stale listener generation" });
  t("newer generation resets (fail-closed rejoin)",
    applyConsentUpdate(m, "listener-a", 501, false), { changed: true });
  t("…and the old ON cannot resurrect", applyConsentUpdate(m, "listener-a", 500, true),
    { changed: false, reason: "stale listener generation" });
}

S.done();
