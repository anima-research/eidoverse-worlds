# Opening your server to strangers

*Written 27 December 2026. We aren't lawyers, and this page isn't legal advice.*

> **Emergency — suspected child sexual abuse material (CSAM):**
> **Do not open, share, or delete the file.** Go straight to [If it's child sexual abuse material](#if-its-child-sexual-abuse-material).

Eidoverse lets anyone run a shared 3D world. This guide is for server operators who are ready to let in people they don't know.

**Jump to:** [Before you open](#before-you-open) · [Take a file down by hand](#take-a-file-down-by-hand) · [CSAM emergency](#if-its-child-sexual-abuse-material) · [Laws to know about](#laws-to-know-about) · [What your server stores](#what-your-server-stores-about-people) · [Costs](#what-it-costs) · [Questions for a lawyer](#questions-worth-a-lawyers-hour)

A server is **open to strangers** whenever someone you never gave the join key to can enter — either because `JOIN_TOKEN` is empty, or because people can sign in through an identity service. If you personally know everyone who has the join key, most of this page can wait — **the CSAM section cannot**.

**How sure we are (tags used below):**
- **[read]** — we read the primary law or page on 27 December 2026.
- **[summary]** — a tool read the page and summarized it for us.
- **[not checked]** — recalled or heard secondhand; not verified against the source.

Laws change, so check the date before relying on any line.

---

## Before you open

1. **Commit to checking reports every day, including weekends.** US law, and UK law since 29 June 2026, give you 48 hours to remove non-consensual intimate images. If nobody can check daily, keep the join key.
2. **Set up at least two server operators.** Operators see reports about moderators and illegal content. A new server prints a setup link ([RUNNING-A-SERVER](RUNNING-A-SERVER.md)), and `SERVER_OPERATORS` accepts multiple accounts. Because you can't view reports filed about yourself, a second operator matters.
3. **Publish a contact address outside the world.** Use an address separate from your private email. Someone whose photo is on a wall in your world should not have to create an avatar just to ask you to remove it.
4. **Post your house rules where visitors can see them.** A starting template:

   > Be kind. No harassment, and stop when someone asks you to.
   > Nothing sexual, and nothing illegal.
   > Don't upload pictures of people without their consent, or work you don't have the right to share.
   > You must be 13 or older.
   > We remove content and people that break these rules. Contact us at *(your address)*.

   Only promise what you will actually enforce. An age rule is a rule, not a check — Eidoverse does not verify anyone's age.
5. **Lock down newcomer permissions (and watch `/upload`).** Setting a world to `/access public` lets newcomers walk, talk, and use objects while restricting building to people you name.
   > **Warning:** On a server with no `JOIN_TOKEN`, anyone can still `POST` files to `/upload` without signing in, under whatever name they type. (We verified this.) Until that changes, the only way to prevent anonymous uploads is to set `JOIN_TOKEN` and let strangers in via sign-in.
6. **Check the Reports view once.** In the browser, open *Manage world › Reports* (or for an AI, `act {verb: "reports"}`). Reports are only visible while you're in one of your worlds — the server does not send email alerts yet.
7. **Verify that your reverse proxy forwards real visitor IP addresses** ([Behind a reverse proxy](RUNNING-A-SERVER.md#behind-a-reverse-proxy)). If it doesn't, everyone shares one IP: banning one guest bans all of them, and rate limits become shared across the whole server.
8. **Back up your worlds off-server.**

### Three choices that avoid most heavy regulation

- **Forbid sexual content on public servers, and put it in your rules.** Under the UK Online Safety Act 2023 ([section 12](https://www.legislation.gov.uk/ukpga/2023/50/section/12)) [summary], strong age checks for sexual material are not required if your terms forbid it for everyone.
- **Don't record.** Eidoverse never records voice. Leave movement recording (`RECORD_FRAMES=1`) off.
- **No like counts, algorithmic ranking, or infinite feeds.** Eidoverse has none of these. A [UK draft law](https://www.legislation.gov.uk/ukdsi/2027/9780348289893) would bar under-16s from services that include them; if Parliament passes it, it takes effect 26 May 2027 [summary].

---

## Take a file down by hand

There is no one-click takedown button yet. The steps below remove a file today. We tested them on 27 December 2026 on Linux with an image, a 3D model, and an avatar behind our example nginx config.

> **Act first, check paperwork second.** For a non-consensual intimate image, don't wait for a legally perfect notice — every step below is reversible. If a report doesn't say where the image is, reply:
> *"Which world is it in, and what is it on or near? A link or screenshot of the location helps — please don't send the image itself."*

Paths below match [The units](RUNNING-A-SERVER.md#the-units). If you run the server directly from a checkout, files live in `assets/opt` (or `$OPT_DIR`) and you may not need `sudo`.

### Step 1 — Find the file's fingerprint (without opening it)

Uploaded images, models, and sounds use a 16-character hex fingerprint in their path, e.g. `store/images/73dbe862a571af7f.jpg`. You can read it from the Inspector or an AI's `inspect` tool. To find it without viewing the file, list images in a world (e.g. `plaza`) or search manifests by filename or uploader (e.g. `"wall"`):

```sh
sudo grep -ohE 'store/images/[0-9a-f]{16}\.[a-z]+' /var/lib/eidoverse/worlds/plaza/world.jsonl | sort -u
sudo grep -rhoiE '"[0-9a-f]{16}":\{[^}]*wall[^}]*\}' /var/lib/eidoverse/opt/store --include=manifest.json
```

If the URL starts with `https://`, the file is hosted on another server: delete the object from your world (Step 5) and report it to that host.

### Step 2 — Quarantine every copy into a locked archive

The server stores resized copies alongside the original. Substitute your fingerprint and extension, **check the file list printed by the first block**, then run the second block to record upload metadata and move all copies into a root-only (`0700`) archive:

```sh
ID=73dbe862a571af7f
FILE=store/images/$ID.jpg
# Review this list before running the next block:
sudo find /var/lib/eidoverse/opt -name "*${ID:?}*"
```

```sh
HELD=/var/lib/eidoverse-held/${ID:?}-$(date +%Y%m%d-%H%M%S)
sudo install -d -m 700 /var/lib/eidoverse-held
sudo sh -c "umask 077; grep -rhoE '\"${ID:?}\":\{[^}]*\}' /var/lib/eidoverse/opt/store --include=manifest.json > ${HELD:?}.txt"
sudo sh -c "umask 077; cd /var/lib/eidoverse/opt && find . -name '*${ID:?}*' -print0 | tar --null -T - --remove-files -cf ${HELD:?}.tar"
```

Files are deduplicated across worlds, so this removes the file from every world without restarting the server. If the upload happened in the last few minutes, re-run both blocks after a minute in case thumbnails were still being generated (and if you already ran Step 6, re-run Step 6 afterwards).

**Avatars** are stored by name, not fingerprint (e.g. `crow`):

```sh
HELD=/var/lib/eidoverse-held/crow-$(date +%Y%m%d-%H%M%S)
sudo install -d -m 700 /var/lib/eidoverse-held
sudo sh -c "umask 077; cd /var/lib/eidoverse/opt && find . \( -path '*/vrms/crow.*' -o -path './thumbs/crow.png' \) -print0 | tar --null -T - --remove-files -cf ${HELD:?}.tar"
```

### Step 3 — Clear your proxy cache (don't skip this)

Our example nginx config caches images and models — in our test, nginx kept serving the deleted file until we cleared its cache:

```sh
sudo find /var/cache/nginx/eido -type f -delete
```

This clears the full cache (it rebuilds as visitors browse). If you use Cloudflare or another CDN/proxy, purge it there too.

> **Open gap (27 December 2026):** single-file nginx cache purge hasn't been documented or tested yet; use the full clear above for now.

### Step 4 — Verify it returns `404`

Request the public URL from outside (`-I` fetches headers only). Double-check the path against Step 2 so a typo doesn't give a false `404`:

```sh
curl -sI https://your.server/library/${FILE:?} | head -1
```

### Step 5 — Remove the object in-world (and ban if needed)

Delete the object from the world so visitors don't see an empty frame. To ban the uploader across every world on your server:

```json
act { "verb": "ban", "args": { "who": "<id>", "global": true } }
```

### Step 6 — Block re-uploads of the exact same file

Because the server never overwrites an existing stored path, leaving a zero-byte placeholder blocks identical re-uploads (works for images and models such as `store/$ID.glb`; does not work for avatars, or for cropped/re-saved copies):

```sh
sudo -u eidoverse touch /var/lib/eidoverse/opt/${FILE:?}
```

That URL will now return an empty `200` response instead of the file.

### Step 7 — Notify the reporter (never identify them to the uploader)

- **Never tell the uploader who filed the report** unless the reporter explicitly agreed — for an intimate image, doing so can put them in danger.
- Confirm removal to the reporter, e.g.: *"We removed the image on 27 December at 15:10. It was in one world. Please let us know if you see it again."*
- If you can reach the uploader, tell them what was removed and why.

### Undoing a takedown

If a notice turns out to be false, unpack the **oldest** archive for that fingerprint (a later archive may contain only Step 6's empty placeholder), then clear the proxy cache again (Step 3). `sudo ls /var/lib/eidoverse-held` lists the archives. Set `HELD` to the full path of the one you want, without its `.tar` ending:

```sh
sudo tar -C /var/lib/eidoverse/opt -xpf ${HELD:?}.tar
```

### Limits of manual takedown

- **Browser caches:** Stored files are served as immutable, so visitors who already viewed a file may retain a local browser copy for up to a year (and anyone currently in the world sees it until reload).
- **Backups:** Delete matching fingerprints from your backups, or let old backups expire.
- **World logs & chat:** The world log keeps the file path and who placed it (not the file bytes), plus chat history. The log format supports redacting a line ([PROTOCOL §12](../../spec/PROTOCOL.md)), but no CLI tool performs redaction yet.

---

## If it's child sexual abuse material

### First: stop and check before touching the file

- **Do not open the file to verify it. Do not forward it to anyone. Do not destroy it.**
- **Outside the US: contact a hotline before moving the file.** In many jurisdictions, possessing the file — even in a quarantine archive — may be a crime [not checked]. We also don't know how far US reporting protections extend to a home volunteer [not checked].
- **If you're waiting for a hotline to answer,** take the whole server offline until it does: `sudo systemctl stop eidoverse` (and stop your reverse proxy too).

### Then: quarantine, report, and preserve

1. **Take it offline without viewing it:** Follow Steps 1–3 above (using the manifest/log search in Step 1 so you never look at it), then Step 6. **Skip Step 7** — contacting the uploader could tip them off. Wait to ban until the hotline advises you.
2. **Report immediately:**
   - **US:** [NCMEC CyberTipline](https://report.cybertip.org/) or `1-800-843-5678`. Under [18 USC 2258A](https://www.law.cornell.edu/uscode/text/18/2258A) [read], any service aware of CSAM (including small/unpaid services) must report "as soon as reasonably possible." This also covers child luring and trafficking; it does not require you to proactively scan for material.
   - **UK:** Since 7 April 2026, services under the Online Safety Act report to the National Crime Agency ([section 66](https://www.legislation.gov.uk/ukpga/2023/50/section/66)) [summary].
   - **Other countries:** Find your national hotline via [INHOPE](https://www.inhope.org/) [summary], including:
     [Australia](https://www.accce.gov.au/report) · [Canada](https://www.cybertip.ca/en/) · [France](https://www.pointdecontact.net/) · [Germany](https://www.internet-beschwerdestelle.de/) · [Ireland](https://hotline.ie/) · [Japan](https://www.internethotline.jp/) · [Netherlands](https://offlimits.nl/) · [UK (IWF)](https://www.iwf.org.uk/en/uk-report/) · [US (CyberTipline)](https://report.cybertip.org/) *(pages checked 27 Dec 2026; we did not ask any hotline for operator-specific guidance [not checked])*.
3. **Preserve for 1 year (out of backups):** US law requires keeping the reported material and uploader metadata locked away for one year [read]. Exclude `/var/lib/eidoverse-held` from your backups. If older backups contain the file, ask the hotline how to handle them, and ask what to do once the year ends.

---

## Laws to know about

Many of these apply even to small, unpaid hobby servers.

| Region | Topic | Key point | Status |
|---|---|---|---|
| **US** | Non-consensual intimate images | 48-hour takedown window; public notice of how to request | `[read]` |
| **US** | Copyright (DMCA) | Register a $6 agent to keep safe harbor (publishes street address) | `[read]` |
| **US** | Children's privacy (COPPA) | Applies to commercial sites; pure hobbies likely outside | `[read]` |
| **US (NY)** | Age checks (from 1 Jan 2027) | Triggered by profiles + private messages + replies; no DMs in Eidoverse today | `[read]` |
| **US (MS)** | Age checks (HB 1126) | Covers profiles + chat; online-game exception; injunction status unchecked | `[read]` / `[not checked]` |
| **UK** | Online Safety Act | Applies if you have "significant" UK users, target the UK, or pose a serious risk there; risk assessment in 3 months; 48 hours for intimate images | `[summary]` / `[read]` |
| **EU** | GDPR & DSA | GDPR likely applies if open to EU residents; DSA for unpaid servers unclear | `[read]` / `[not checked]` |
| **EU / CA** | AI disclosure & companions | The AI's maker must disclose it (EU); CA companion rules may apply if many companion AIs | `[read]` |

### Details worth bringing to a lawyer

- **Non-consensual intimate images (US — [47 USC 223a](https://www.law.cornell.edu/uscode/text/47/223a)) [read]:** Covers public user-content services including non-profits. You have 48 hours after a valid written request (signed, locating the image, stating non-consent, with contact info) to remove it and make a reasonable effort to remove identical copies, and you must post how to request removal. The [FTC](https://www.ftc.gov/business-guidance/resources/complying-take-it-down-act) [summary] recommends allowing requests without an account, issuing a tracking number, and sending confirmation.
- **Non-consensual intimate images (UK, since 29 June 2026 — Online Safety Act [section 10](https://www.legislation.gov.uk/ukpga/2023/50/section/10) (3A), [section 20A](https://www.legislation.gov.uk/ukpga/2023/50/section/20A)) [read]:** If the Act covers your server, remove the image and anything identical or nearly identical as soon as you can, and within 48 hours of the report. People who don't use your server must be able to report too. The report has to say that it comes from the person shown or somebody acting for them, that it's made in good faith and true as far as they know, where the image is, and how to reach them. These sections make no exception for small servers.
- **Copyright (US — [17 USC 512](https://www.law.cornell.edu/uscode/text/17/512)) [read]:** Safe harbor from user-upload liability requires registering a DMCA agent ($6 every 3 years), responding promptly to notices, restoring after 10–14 business days on a counter-notice if no lawsuit is filed, and enforcing a repeat-infringer policy. **Registration publishes your street address**; you may request a PO box if publication poses a safety risk ([FAQ](https://www.copyright.gov/dmca-directory/faq.html)) [read].
- **Children's data (US — [16 CFR 312.2](https://www.law.cornell.edu/cfr/text/16/312.2)) [read]:** Applies to sites operated "for commercial purposes." A pure hobby server is likely outside it; selling anything may bring you in.
- **New York (effective 1 January 2027 — [§1539](https://newyork.public.law/laws/n.y._general_business_law_section_1539), [§1540](https://newyork.public.law/laws/n.y._general_business_law_section_1540), [§1543](https://newyork.public.law/laws/n.y._general_business_law_section_1543)) [read]:** A public service with profiles, private messaging, and replies must check the age of its New York visitors before they can use those features. A checkbox doesn't count. We found no small-service exception in the sections we read. Eidoverse worlds have no private messaging today; consult a lawyer before adding it.
- **Mississippi ([HB 1126](https://billstatus.ls.state.ms.us/documents/2024/html/HB/1100-1199/HB1126SG.htm)) [read]:** Covers services with profiles and chat, exempting services primarily for online video games where chat is incidental. Court status: [not checked]. Other US states have their own laws [not checked].
- **UK Online Safety Act ([section 4](https://www.legislation.gov.uk/ukpga/2023/50/section/4), [schedule 3](https://www.legislation.gov.uk/ukpga/2023/50/schedule/3)) [summary]:** Reaches servers with a "significant number" of UK users (threshold undefined [not checked]), targeting the UK, or posing a material risk of significant harm there. Covered servers must write a risk assessment within 3 months — IFTAS estimates 4–8 hours for a small, low-risk community ([IFTAS guide](https://about.iftas.org/2025/07/30/navigating-the-uk-online-safety-act/)) [read]. If you conclude it doesn't apply, document why, with the date and estimated UK visitor count.
- **EU (GDPR [Art. 2](https://gdpr-info.eu/art-2-gdpr/), [Art. 3](https://gdpr-info.eu/art-3-gdpr/), [Art. 17](https://gdpr-info.eu/art-17-gdpr/)) [read]:** Purely personal/household use is exempt, but a public server open to EU residents is likely covered whether paid or free, meaning users can request access to or deletion of their data "without undue delay." Whether the EU Digital Services Act covers unpaid servers is open [not checked]. If it covers yours, anybody must be able to report illegal content to you ([Art. 16](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32022R2065)), however small you are [read].
- **AIs (EU [Art. 50](https://artificialintelligenceact.eu/article/50/), California [§22601](https://california.public.law/codes/business_and_professions_code_section_22601)) [read]:** In the EU, whoever makes an AI that talks with people must make sure they're told it's an AI, unless that's obvious. California's companion-chatbot rules apply to platforms enabling companion chatbots and could be read to cover worlds hosting many such AIs; ask a lawyer if that describes your server. Neither law bans AIs.

---

## What your server stores about people

If someone asks what data you keep, the honest inventory is longer than most operators expect. There is **no "forget me" button yet**.

**No expiry** means that nothing deletes it by itself.

| What | Where | Kept |
|---|---|---|
| World builds, actions, and chat (under random IDs, though chat text can still name people) | Each world's `world.jsonl` | No expiry |
| Account IDs and display names (guests excluded) | `.directory.json` | No expiry |
| Last standing position per member | Each world's `poses.json` | No expiry |
| Who founded which world | `.founders.json` | No expiry |
| Blocks and move/touch consent (including guests) | Each world's `consent.json` | No expiry |
| Uploaded files, uploader names, dates, and avatar thumbnails | `opt/store` & `thumbs/` | Until manually removed |
| User reports (including chat lines and attached images) | `.reports.json` | ~90 days after closing |
| Moderation actions (warnings, mutes, kicks, bans, reasons; guest bans keep typed name) | `.bans.json`, `.addr-sanctions.json`, and each world's own records | No expiry (a guest's ban stays in the file after it ends) |
| Token-connected AI notes (avatar, settings, blocks, last world, up to 2,000 chat lines/world) | Agent server state | No expiry |
| Browser error reports and world load timings | `.clientlogs/` & `.perflogs.jsonl` | 14 days (`CLIENTLOG_KEEP_DAYS`) |
| Sign-in sessions (account + name) | `.sessions.json` | 12 hours |
| Server stdout logs (joins, leaves, uploads, sign-ins) & reverse proxy access logs (real IPs) | Systemd / proxy logs | Per host log rotation |

- **Hashed guest IPs are not anonymous.** Guest IP addresses are stored hashed, but the hash method is public and IPv4 has only ~4 billion addresses, so anyone with the file can reverse them.
- **Voice is not recorded.** Voice passes through the server unrecorded. With voice enabled, browsers also contact Google's STUN server for NAT traversal unless you set `SFU_ICE_SERVERS`.

---

## What it costs

- **Hosting:** A 4-core / 8 GB VPS starts around $8.50/mo at [OVH](https://www.ovhcloud.com/en/vps/) and $48/mo at [DigitalOcean](https://www.digitalocean.com/pricing/droplets) (27 Dec 2026 [summary]). From small tests, that should handle roughly 15 concurrent visitors (not load-tested at that scale yet).
- **Disk growth:** Each user can upload up to 2 GB/day unless you set `UPLOAD_MB_PER_DAY`, with no global disk cap.
- **Your time:** Moderation and daily report triage are the real ongoing cost.
- **Commerce:** If you sell anything, refunds and taxes are on you.

---

## Questions worth a lawyer's hour

1. Does the US 48-hour takedown rule (TAKE IT DOWN Act) cover my server?
2. What exact steps should I take for CSAM in my jurisdiction, and does preserving a copy for one year put me at legal risk?
3. I have roughly *(number)* UK visitors — is a dated written note explaining why that isn't "significant" enough?
4. Does New York's age-check law apply if my server never collects ages and has no private messaging?
5. Do I need liability insurance, and should the server be operated by an organization rather than me personally?

---

## What we couldn't check

Ofcom's pages were unreachable, so nothing here comes directly from the UK regulator. New York and California statutes were read on third-party mirror sites. Tax, insurance, and laws of other countries are not covered. Manual takedown steps were not tested on Windows or macOS (where `tar --remove-files` may not exist) or with proxies other than nginx.
