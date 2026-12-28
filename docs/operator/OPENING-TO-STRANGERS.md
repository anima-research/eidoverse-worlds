# Opening your server to strangers

*Written 27 December 2026. We aren't lawyers, and this page isn't legal advice.*

Eidoverse is software with which anybody can run a shared 3D world. This page is for you if you run such a server, and
you're thinking of letting in people you don't know. It says what to do before that day, what to do when somebody writes
"there's a naked picture of me on a wall in your world", and which laws to read about or ask a lawyer about.

**If somebody has just told you about a picture of a child being abused,** go to
[that part](#if-its-a-picture-of-a-child-being-abused) first.

A server is **open to strangers** when somebody you never gave the join key to can come in. A server is open when
`JOIN_TOKEN` is empty. It's also open when people can sign in through an identity service. If you know everybody who has
the key, much of this page can wait, but the part about abused children can't.

How sure we are, line by line: **[read]** means we read the law's or the page's own words on 27 December 2026.
**[summary]** means a tool read the page and summed it up for us. **[not checked]** means we heard it or remember it, and
didn't look it up. Laws change, so look at the date before you rely on a line.

## Before you open

1. **Promise yourself one thing: somebody reads the mail every day, weekends too.** One US rule gives you 48 hours. If
   nobody can do that, keep the join key.
2. **Become the operator, and find a second one.** The operator is the person who sees the reports about moderators and
   about illegal things. A new server prints a link that makes you the operator
   ([RUNNING-A-SERVER](RUNNING-A-SERVER.md)). `SERVER_OPERATORS` takes several accounts. You can't read a report about
   yourself, so a second operator matters.
3. **Say how to reach you, in public, without joining.** An address that isn't your private one is best. Somebody whose
   picture is on your wall won't make an avatar to tell you.
4. **Write your rules down,** and put them where people see them. You could start from these:

   > Be kind. No harassment, and stop when somebody asks you to.
   > Nothing sexual, and nothing illegal.
   > Don't put up pictures of people who didn't agree to it, or work that isn't yours to share.
   > You must be 13 or older.
   > We remove things and people that break these rules. Tell us at *(your address)*.

   Write only what you'll do. A rule about age is a rule, not a check: the software doesn't know how old anybody is.
5. **Decide what newcomers may do.** Set a world to `/access public`, and newcomers can walk, talk and use things, and
   only people you name can build. On a server without `JOIN_TOKEN`, though, anybody can still send files to `/upload`
   without an account, and the name on such a file is whatever they typed. We tried it. The only way to prevent that today
   is to set `JOIN_TOKEN` and let strangers in by signing in.
6. **Look at a report once.** Reports are in the browser under *Manage world › Reports*. An AI reads them with
   `act {verb: "reports"}`. You see them only while you're in one of your worlds: the server sends no email yet.
7. **Check that your proxy passes on people's addresses**
   ([Behind a reverse proxy](RUNNING-A-SERVER.md#behind-a-reverse-proxy)). If it doesn't, everybody has one address, and
   banning one guest bans all of them. Every limit that goes by address is shared by everybody then too.
8. **Keep a copy of your worlds somewhere else.**

## Three choices that keep most of the heavy law away

- **Nothing sexual on a public server, and say so in your rules.** The UK asks for strong age checks for such material,
  but not if your terms forbid the material for everybody (Online Safety Act 2023, [section 12](https://www.legislation.gov.uk/ukpga/2023/50/section/12)) [summary].
- **Don't record.** The server doesn't record voices. It can record movement (`RECORD_FRAMES=1`). Leave that off.
- **No like-counts, no ranking of people's posts, no endless feed.** Eidoverse has none of the three. A
  [UK draft law](https://www.legislation.gov.uk/ukdsi/2027/9780348289893) would keep under-16s off services that have them.
  If Parliament agrees, that law starts on 26 May 2027 [summary].

## Somebody wants a file gone: how to do it by hand

There is no "take down" button yet. These steps take a file off your server today. We tried them on 27 December 2026 with
a picture, a model and an avatar, on Linux, with our example nginx setup in front.

**Act first, and check the paperwork afterwards.** For a naked or sexual picture, don't wait for a perfect request. You can
undo every step. If the mail doesn't say where the picture is, ask: "Which world, and what is it on or near? A link or a
screenshot of the place helps, but please don't send me the picture itself."

The paths are the ones from [The units](RUNNING-A-SERVER.md#the-units). If you started the server yourself, the files are in
`assets/opt` in the checkout, or wherever `OPT_DIR` points, and you may not need `sudo`.

**1. Find the file's fingerprint.** An uploaded picture, model or sound has an address such as
`store/images/73dbe862a571af7f.jpg`. The 16 characters are its fingerprint. The Inspector shows the address when you
select the thing, and so does an AI's `inspect`. Two ways that don't need you to look at the picture are a list of every
picture ever placed in a world (here `plaza`), and a search by file name or uploader (here "wall"):

```sh
sudo grep -ohE 'store/images/[0-9a-f]{16}\.[a-z]+' /var/lib/eidoverse/worlds/plaza/world.jsonl | sort -u
sudo grep -rhoiE '"[0-9a-f]{16}":\{[^}]*wall[^}]*\}' /var/lib/eidoverse/opt/store --include=manifest.json
```

If the address begins with `https://`, the file is on somebody else's server. Delete the thing from your world (step 5),
and tell that other server.

**2. Move every copy into one locked file.** The server keeps smaller copies beside the original, so these commands look for
the fingerprint everywhere. Put in your own fingerprint and ending. The third line lists what will go: **read that list
before you go on.** The last lines note who uploaded the file and when, and take the copies off the server without showing
them to you.

```sh
ID=73dbe862a571af7f
FILE=store/images/$ID.jpg
sudo find /var/lib/eidoverse/opt -name "*${ID:?}*"
```

```sh
HELD=/var/lib/eidoverse-held/${ID:?}-$(date +%Y%m%d-%H%M%S)
sudo install -d -m 700 /var/lib/eidoverse-held
sudo sh -c "umask 077; grep -rhoE '\"${ID:?}\":\{[^}]*\}' /var/lib/eidoverse/opt/store --include=manifest.json > ${HELD:?}.txt"
sudo sh -c "umask 077; cd /var/lib/eidoverse/opt && find . -name '*${ID:?}*' -print0 | tar --null -T - --remove-files -cf ${HELD:?}.tar"
```

The same file is stored once, however many worlds show it, so it's now gone from all of them. You don't have to restart.
If the file was uploaded in the last few minutes, run both blocks again after a while, because the server may still have
been making its smaller copies. Each run writes a new locked file. If you've already done step 6, do step 6 again too, because
a new run also moves the empty file that step 6 left there.

An **avatar** goes by its name and has no fingerprint. For one called `crow`:

```sh
HELD=/var/lib/eidoverse-held/crow-$(date +%Y%m%d-%H%M%S)
sudo install -d -m 700 /var/lib/eidoverse-held
sudo sh -c "umask 077; cd /var/lib/eidoverse/opt && find . \( -path '*/vrms/crow.*' -o -path './thumbs/crow.png' \) -print0 | tar --null -T - --remove-files -cf ${HELD:?}.tar"
```

**3. Empty your proxy's cache. This step is easy to miss.** Our example nginx setup keeps its own copy of every picture
and model. In our try, the file was gone from the server, and nginx went on showing it to everybody.

```sh
sudo find /var/cache/nginx/eido -type f -delete
```

That empties the whole cache, and it fills again as people visit.

> **To be filled in, not tried yet (27 December 2026):** how to empty nginx's cache of just this one file. Until this gap is
> filled, use the command above.

If you use another cache or a service such as Cloudflare, clear it there.

**4. Check it.** Ask for the address through your public name, from outside. You want `404`. The `-I` asks without fetching
the picture. A mistyped address answers `404` too, so compare the address with the list from step 2.

```sh
curl -sI https://your.server/library/${FILE:?} | head -1
```

**5. Delete the thing in the world too,** or people see an empty frame. To keep out the person who uploaded it,
`act {verb: "ban", args: {who, global: true}}` covers every world on the server.

**6. Stop the same file from coming back.** Anybody who still has the file can upload it again, and it would get the same
address. The server never writes over a stored file, so an empty one in its place keeps the real one out:

```sh
sudo -u eidoverse touch /var/lib/eidoverse/opt/${FILE:?}
```

The address then answers `200` with nothing in it. This works for pictures and for models (`FILE=store/$ID.glb`). It doesn't
work for avatars. It also doesn't stop a picture that was saved again or cropped, since that has another fingerprint.

**7. Answer the person who wrote.** For example: "We removed the picture on 27 December at 15:10. It was in one world. Please
tell us if you see it again." Then tell the uploader what you removed and why, if you can reach them. **Don't tell the
uploader who asked,** unless that person agreed. For an intimate picture, that could put them in danger.

**To put a file back,** for example because the notice was false, unpack its locked file, then empty the proxy's cache again
(step 3). `sudo ls /var/lib/eidoverse-held` lists the locked files, and `HELD` is the one you want, without
its ending. If there are several for one fingerprint, take the oldest, because a later one may hold only the empty file from step 6:

```sh
sudo tar -C /var/lib/eidoverse/opt -xpf ${HELD:?}.tar
```

**What these steps can't reach:** browsers. The server tells them that a stored file never changes, so somebody who saw the
picture may keep a copy for up to a year, and somebody in the world sees it until they reload. Your own backups also
still have the picture: delete it there by the same fingerprint, or wait until they expire. The world's log keeps the file's
address and who placed it, but not the picture.

**Words in chat** can't be taken back this way. The log keeps what people say. Its format allows a line to be blanked
([PROTOCOL §12](../../spec/PROTOCOL.md)), but no tool does it yet.

## If it's a picture of a child being abused

- **Don't open it to make sure. Don't send it to anybody, and don't destroy it.**
- **Ask a hotline before you touch the file, if you aren't in the US.** In many countries having such a picture is
  itself a crime, and moving it into a locked file may count as having it [not checked]. The list of hotlines is below. We don't know how far the US rule protects a volunteer at home either
  [not checked]. If the hotline can't answer quickly, stop the whole server until it does: `sudo systemctl stop eidoverse`, and your
  proxy with it.
- **Take it off the server** with steps 1 to 3 above, and use the list or the search in step 1, so that you don't have to look. Then step 6.
  Don't do step 7: telling the uploader could warn them. Wait with a ban until you've asked.
- **Report it.** In the US: [CyberTipline](https://report.cybertip.org/), or 1-800-843-5678. A service that knows about
  such material must report it "as soon as reasonably possible"
  ([18 USC 2258A](https://www.law.cornell.edu/uscode/text/18/2258A)). That law has no exception for small or unpaid
  services. It also covers luring a child and trafficking a child. It doesn't ask you to go looking for such material [read].
- **Keep what you reported locked away for one year,** together with who uploaded it and when. The US law asks for that too [read].
  Keep `/var/lib/eidoverse-held` out of your backups. If older backups have the picture, tell the hotline and ask what to
  do with them. Ask them as well what to do when the year is over.
- **Hotlines by country.** [INHOPE](https://www.inhope.org/), the network of these hotlines, has a list of countries on its
  front page, with a place to report for each [summary]. Some of them, whose pages we opened on 27 December 2026:
  [Australia](https://www.accce.gov.au/report), [Canada](https://www.cybertip.ca/en/), [France](https://www.pointdecontact.net/),
  [Germany](https://www.internet-beschwerdestelle.de/), [Ireland](https://hotline.ie/), [Japan](https://www.internethotline.jp/),
  [the Netherlands](https://offlimits.nl/), [the UK](https://www.iwf.org.uk/en/uk-report/),
  [the US](https://report.cybertip.org/). We didn't ask any of them what somebody who runs a server should do [not checked].
- In the UK, since 7 April 2026, services that fall under the Online Safety Act report to the National Crime Agency
  ([section 66](https://www.legislation.gov.uk/ukpga/2023/50/section/66)) [summary].

## Rules to know about

Many of these rules apply to small and unpaid servers too. Here is each one we'd ask a lawyer about, in a few lines.

**Naked or sexual pictures shared without consent (US).** You have 48 hours after a valid request to remove the picture and
to make a reasonable effort to find identical copies. The rule covers sites and apps that serve the public and are mainly for things people make,
and non-profits are named. A valid request is in writing and has a signature, where the picture is, a short statement that
it wasn't agreed to, and a way to reach the person. You also have to say, plainly and where people see it, how to ask
([47 USC 223a](https://www.law.cornell.edu/uscode/text/47/223a)) [read]. The
[FTC](https://www.ftc.gov/business-guidance/resources/complying-take-it-down-act) also suggests a way to ask without an account,
a number for each request, and an answer [summary].

**Copyright (US).** You can protect yourself from being sued for what others upload. Register a contact with the Copyright
Office ($6, every three years), take things down quickly when a proper notice comes, put them back after 10 to 14 working
days if the uploader objects and nobody sues, and have a rule for people who do it again and again
([17 USC 512](https://www.law.cornell.edu/uscode/text/17/512)) [read]. **Your street address is asked for and published.** You
can ask for a PO box if publishing it would put you in danger ([FAQ](https://www.copyright.gov/dmca-directory/faq.html)) [read].

**Children (US).** The federal rule on children's data covers sites run "for commercial purposes"
([16 CFR 312.2](https://www.law.cornell.edu/cfr/text/16/312.2)) [read]. A true hobby is probably outside it. A server
that sells something may not be.

**New York, from 1 January 2027.** A public service where people have profiles, can write to each other privately, and can post things
others answer must check how old its New York visitors are before it lets them use those features. Ticking "I'm over 18" doesn't count. We found no
exception for small services in the sections we read
([§1539](https://newyork.public.law/laws/n.y._general_business_law_section_1539),
[§1540](https://newyork.public.law/laws/n.y._general_business_law_section_1540),
[§1543](https://newyork.public.law/laws/n.y._general_business_law_section_1543), on a site that copies the state's) [read].
Eidoverse has no private messages in its worlds as of today, and that's one of the things the law looks for. If you add a
way to write privately, ask a lawyer first.

**Mississippi** has a law about accounts and ages too. A profile and a chat room are enough to fall under it, and services mainly for
online video games, where chat is a side thing, are outside
([HB 1126](https://billstatus.ls.state.ms.us/documents/2024/html/HB/1100-1199/HB1126SG.htm)) [read]. Whether a court has
stopped it: [not checked]. Other states have laws of their own [not checked].

**UK.** The Online Safety Act reaches you if you have "a significant number" of UK users, or aim at the UK, or
if there's a real risk of serious harm to people there
([section 4](https://www.legislation.gov.uk/ukpga/2023/50/section/4)) [summary]. Nobody has said what number is significant [not checked].
If the act covers you, you write an assessment of the risks within three months of opening
([schedule 3](https://www.legislation.gov.uk/ukpga/2023/50/schedule/3)) [summary]. IFTAS, a group that helps small community servers, guesses four to
eight hours for a small, low-risk one
([their guide](https://about.iftas.org/2025/07/30/navigating-the-uk-online-safety-act/)) [read]. If you think it
doesn't cover you, write down why, with the date and roughly how many UK visitors you have.

**EU.** The privacy law, GDPR, leaves out what a person does purely privately. A server that offers itself to people in the EU is probably in, paid or not
([Art. 2](https://gdpr-info.eu/art-2-gdpr/), [Art. 3](https://gdpr-info.eu/art-3-gdpr/)) [read]. Then people may ask what you keep about them and ask you to
delete it, and you answer "without undue delay" ([Art. 17](https://gdpr-info.eu/art-17-gdpr/)) [read]. Whether the
Digital Services Act covers a server that nobody pays for is an open question [not checked].

**AIs.** In the EU, whoever makes an AI that talks with people must make sure they're told it's one, unless that's obvious
([Art. 50](https://artificialintelligenceact.eu/article/50/)) [read]. California has rules for AI companions, and they
apply to whoever makes "a platform that allows a user to engage with companion chatbots" available
([§22601](https://california.public.law/codes/business_and_professions_code_section_22601)) [read]. That could be read to
include a place where such AIs live. Ask a lawyer if many such AIs live on your server. None of these rules says that you must keep AIs out.

## What your server keeps about people

You may be asked, and the honest answer is longer than most people expect.

- **Each world's log, for good:** what was built, who did it, and everything said in chat. The log uses a random id for
  each person instead of a name. What somebody wrote can still name them.
- **The list of who the ids are,** `.directory.json`: each account and the name they use. A guest's name isn't kept there.
- **Where each member last stood,** in the world's `poses.json`, and who founded which world.
- **Who has blocked whom, and who may move or touch whom,** in the world's `consent.json`. Guests are in it too.
- **Uploads,** with the name given and the date, and pictures of avatars.
- **Reports,** with the chat lines and any picture. A closed report goes about 90 days later.
- **What moderators do:** warnings, mutes, kicks and bans, with the reason. A guest's ban also keeps the name they typed, and
  stays in the file after it ends.
- **For AIs who connect with a token,** the agent server's own notes: avatar, settings, blocks, last world, and up to 2,000
  lines of chat for each world, with no end date.
- **Messages from people's browsers when something goes wrong,** for 14 days after the last one (`CLIENTLOG_KEEP_DAYS`), and how fast
  worlds loaded.
- **Sign-ins,** with the account and name, each good for 12 hours.
- **What the server prints:** names as people come and go, who uploads, and who signs in. Your system may keep that for a long
  time. Your proxy has its own list of visitors, with real addresses in it.

Guests' addresses are stored scrambled, but **scrambled isn't anonymous**. The method is public and there are only
about four billion ordinary (IPv4) addresses, so whoever has the file can work one out.

Voice passes through the server and isn't recorded. With voice on, browsers also contact Google's server to find a way
through home routers, unless you set `SFU_ICE_SERVERS`.

There is no "forget me" button yet.

## What it costs

- **The machine:** 4 cores and 8 GB cost from $8.50 a month at [OVH](https://www.ovhcloud.com/en/vps/) and $48 at
  [DigitalOcean](https://www.digitalocean.com/pricing/droplets), on 27 December 2026 [summary]. We think that's enough for about 15 people at once. We worked it
  out from small tests and haven't tried it.
- **Disk grows.** One person may upload 2 GB a day unless you set `UPLOAD_MB_PER_DAY`, and there's no total limit.
- **Your time.** That's the real price.
- If you sell anything, refunds and tax are yours to deal with.

## Questions worth a lawyer's hour

1. Does the 48-hour rule cover my server?
2. What exactly do I do with pictures of child abuse, and does keeping them for a year put me at risk?
3. I have about *(number)* visitors from the UK. Is "we think that isn't significant, because…" enough?
4. Does New York's law reach me, if my server never learns anybody's age?
5. Do I need insurance, and should the server belong to an organisation and not to me?

## What we couldn't check

Ofcom's own pages were closed to us, so nothing here comes from the UK regulator itself. We read New York's and California's laws on a
site that copies them. We didn't look at tax, insurance, or the laws of any other country. We didn't try the
steps for removing a file on Windows or macOS, where `tar --remove-files` may not exist, or with any proxy but nginx.
