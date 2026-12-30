import type { WorldAgent } from "./agent.ts";
import { type ActResult, type Entity, done, refused, RAGDOLL_ROOT_DROP, PLACE_SIGHT_M, posePosition, offSwitches, switchedOff } from "./agent-result.ts";
import { standOn, inWorld, lineOfSight } from "./physics.ts";
import { placed, placesOf, inRegion, names, destinationOf, toLocal, frameVolume, type Place, type Destination, type PlaceHolder } from "../shared/places.js";
import { shown } from "../shared/shown.js";
import { firstSentence, graphemeList, quoted, nameWords } from "../shared/text.js";
import { isNamed, searchForm, unshown } from "../shared/entity-ref.js";
import { nameShown } from "../shared/protocol/names.js";
import { isFiniteVec3 } from "../shared/protocol/is.js";
import * as OP from "../shared/requests.js";
import { partHint } from "./effective.ts";
import { footprint } from "../shared/shove.js";
import { recordComponents } from "../shared/protocol/view.js";
import { unseenBy } from "../shared/protocol/perceive.js";

const WORLD_ENTITY = "@world", PLACE_LOOK_MAX = 12, PLACE_LIST_MAX = 200, PLACE_WORDS_MAX = 40, READ_MAX = 8;   // PLACE_WORDS_MAX: how many of the listed say their first sentence; READ_MAX: how many models a name found nowhere has read
const labelOf = (s: string) => graphemeList(s).slice(0, 80).join("");
/** A thing with no entrance is walked up to: stopped this far short of its origin (its footprint unknown) / out from its
 *  footprint's nearest point (metres; the body's own, not the thing's). */
export const THING_STOP = 0.8, THING_STANDOFF = 0.5;

export class AgentPlaces {
  constructor(readonly a: WorldAgent) {}

  /** A thing's named places: its model's own (rooms, doors, seats, arrivals),
   *  then its `places` component on top — which anyone with builder rank can
   *  change at any time. */
  placesOn(e: Entity): Place[] {
    return placesOf(e.model ? this.a.modelMetaOf(e.model) : undefined, recordComponents(e).places);
  }

  private placeHolder(e: Entity, nowMs = Date.now()): PlaceHolder | null {
    const f = this.a.eff(e.id, nowMs);
    const s3 = f.ok ? f.scale3 : undefined;
    const scale = Array.isArray(s3) && s3.every((v) => Number.isFinite(v) && v !== 0) ? s3 : f.ok ? f.scale : undefined;
    return f.ok ? { id: e.id, name: this.a.refName(e.id), pos: f.pos, yaw: f.yaw, q: f.quat, scale } : null;
  }

  /** Places that belong to no thing ("the meadow"): @world's places component, in world coordinates. */
  worldPlaces(): Place[] {
    return placesOf(null, this.a.replica?.st?.entities?.[WORLD_ENTITY]?.c?.places);
  }
  private static readonly WORLD_HOLDER: PlaceHolder = { id: WORLD_ENTITY, pos: [0, 0, 0], yaw: 0, scale: 1 };

  private placeHolders(nowMs = Date.now()): { id: string; h: PlaceHolder | null; ps: Place[]; e: Entity | null }[] {
    const out: { id: string; h: PlaceHolder | null; ps: Place[]; e: Entity | null }[] = [];
    const wp = this.a.worldPlaces();
    if (wp.length) out.push({ id: WORLD_ENTITY, h: AgentPlaces.WORLD_HOLDER, ps: wp, e: null });
    const st = this.a.replica?.st;
    for (const e of this.a.entities.values()) {
      if (switchedOff(this.a.entities, e.id) || st?.entities?.[e.id] && unseenBy(st, e.id)) continue;   // a hidden thing's places are left out for whoever may inspect it too, as look leaves it out
      const ps = this.a.placesOn(e);
      if (ps.length) out.push({ id: e.id, h: this.placeHolder(e, nowMs), ps, e });
    }
    return out;
  }

  /** Every named place here, nearest first: where a walk to it aims (its floor), how far, which floor. */
  placesNear(from: number[] = [this.a.pos.x, this.a.pos.y, this.a.pos.z]): { ref: string; place: Place; dest: Destination; d: number }[] {
    const out: { ref: string; place: Place; dest: Destination; d: number }[] = [];
    for (const { id, h, ps } of this.placeHolders()) {
      if (!h) continue;
      for (const p of ps) { const dest = destinationOf(h, p); out.push({ ref: `${id === WORLD_ENTITY ? id : this.a.refName(id)}/${nameWords(p.name)}`, place: p, dest, d: Math.hypot(dest.x - from[0], dest.z - from[2]) }); }
    }
    return out.sort((a, b) => a.d - b.d);
  }
  private static placeLine(x: { ref: string; place: Place; dest: Destination; d: number }) {
    return `${x.ref}${x.place.label && x.place.label !== x.place.name.replace(/_/g, " ") ? ` ${quoted(x.place.label, 80)}` : ""} (${x.d.toFixed(1)} m, floor ${x.dest.y.toFixed(2)} m)`;
  }
  /** move {to: "?"}: every named place, seen or not, nearest first, at most PLACE_LIST_MAX. move {to: "?<text>"}
   *  lists only those whose "thing/place" or label holds that text (any case). The nearest PLACE_WORDS_MAX that their
   *  builder has described say so, by the first sentence. */
  placeList(filter = ""): string {
    const f = searchForm(filter);
    const at = this.a.myPlace();
    const all = this.a.placesNear(at ? [at.x, at.y, at.z] : undefined).filter((x) => !f || searchForm(`${x.ref} ${x.place.label ?? ""}`).includes(f));
    if (!all.length) return f ? `no named places here whose name or label holds "${filter.trim()}" — move {to: "?"} lists them all`
      : "no named places here — a model can declare them, and name_place names a spot";
    const says = (x: { place: Place }) => !!x.place.description?.trim();
    const shown = all.slice(0, PLACE_LIST_MAX), more = all.length - shown.length;
    return `named places here${f ? ` holding "${filter.trim()}"` : ""}, nearest first${at ? "" : " (seat unresolved: distances from where you boarded)"} (move {to: "<thing>/<place>"} or a place's name${shown.slice(0, PLACE_WORDS_MAX).some(says) ? '; look {at: "<thing>/<place>"} tells all that is written of one' : ""}):\n${shown.map((x, i) => `  ${AgentPlaces.placeLine(x)}${i < PLACE_WORDS_MAX && says(x) ? ` ${quoted(firstSentence(x.place.description))}` : ""}`).join("\n")}`
      + (more ? `\n…and ${more} more, farther away — narrow it with move {to: "?<text>"} (e.g. "?${shown[shown.length - 1].ref.split("/")[0]}"): only places whose name or label holds that text` : "");
  }
  /** look's listing: the places this body can SEE — a ray from its eye to the place (a point, or a room's
   *  middle a metre over its floor) unblocked by the placed models' fitted colliders (the same ones the feet use, #235)
   *  and the terrain — within PLACE_SIGHT_M, nearest first, at most PLACE_LOOK_MAX. Before the collision modules have
   *  loaded, distance alone decides (and the line says so). */
  placesInSight(from: number[] = [this.a.pos.x, this.a.pos.y, this.a.pos.z]): { lines: string[]; more: number; byDistance: boolean } {
    const eye = [from[0], from[1] + this.a.stature() * 0.93, from[2]];
    const seen: string[] = []; let byDistance = false, total = 0;
    for (const x of this.a.placesNear(from)) {
      total++;
      if (x.d > PLACE_SIGHT_M || seen.length >= PLACE_LOOK_MAX) continue;
      const tip = [x.dest.x, x.dest.y + (x.place.kind === "region" ? 1 : 0.3), x.dest.z];
      const los = inWorld(this.a.world, () => lineOfSight(eye, tip, (wx, wz) => this.a.heightAt(wx, wz)));
      if (los === null) byDistance = true;
      if (los === false) continue;
      seen.push(AgentPlaces.placeLine(x));
    }
    return { lines: seen, more: total - seen.length, byDistance };
  }

  /** The named regions a body standing at `w` is in, smallest first (a room
   *  before the building it is in). */
  placesAt(w: number[]): { entity: { id: string }; place: Place }[] {
    const out: { entity: { id: string }; place: Place; vol: number }[] = [], now = Date.now();
    for (const { id, h, ps } of this.placeHolders(now)) {
      const e = { id };
      if (!h) continue;
      const s3 = frameVolume(h);
      for (const p of ps) {
        if (!inRegion(h, p, w)) continue;
        out.push({ entity: e, place: p, vol: s3 * (p.max![0] - p.min![0]) * (p.max![1] - p.min![1]) * (p.max![2] - p.min![2]) });
      }
    }
    return out.sort((a, b) => a.vol - b.vol);
  }

  /** Where `to` is, as a walk can aim at it, in this order: "thing/place", a
   *  thing alone (its entrance, else its door, else beside it), a place's name
   *  or label alone (the nearest), a thing by its label, or a person (stopping
   *  short of them). A person's name never hides a thing's. */
  destination(to: string): Destination | { refusal: string } {
    const q = to.trim();
    if (!q) return { refusal: "move's to names nothing" };
    const me = this.a.pos, now = Date.now();
    const ci = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    const slash = q.indexOf("/");
    const ents = [...this.a.entities.values()].filter((e) => isFiniteVec3(e.pos));
    if (slash > 0 && q.slice(0, slash) === WORLD_ENTITY) {
      const name = q.slice(slash + 1), ps = this.a.worldPlaces(), p = ps.find((x) => names(x, name));
      return p ? destinationOf(AgentPlaces.WORLD_HOLDER, p) : { refusal: `@world has no place called "${name}"${ps.length ? ` — its places: ${ps.map((x) => nameWords(x.name)).join(", ")}` : ""}` };
    }
    const at = (e: Entity, p: Place): Destination | { refusal: string } => {
      const h = this.placeHolder(e, now);
      const why = h ? "" : (this.a.eff(e.id, now) as { why: string }).why;
      return h ? destinationOf(h, p) : { refusal: `where [${this.a.refName(e.id)}] is right now cannot be worked out (${why})${partHint(why)}` };
    };
    if (slash > 0) {
      const tr = this.a.thingRef(q.slice(0, slash));
      if ("refusal" in tr) return tr;
      const e = ents.find((x) => "id" in tr && x.id === tr.id) ?? ents.find((x) => ci(x.id, q.slice(0, slash)));
      if (!e) return { refusal: `no thing called "${q.slice(0, slash)}" here` };
      const off = offSwitches(this.a.entities, e.id);
      if (off.length) return { refusal: `[${this.a.refName(e.id)}] is switched off${off.some((k) => k !== e.id) ? ` with [${off.filter((k) => k !== e.id).map((k) => this.a.refName(k)).join("], [")}]` : ""}: its places aren't there until it is on (look says how)` };
      const name = q.slice(slash + 1), ps = this.a.placesOn(e), p = ps.find((x) => names(x, name));
      if (!p) return { refusal: `[${this.a.refName(e.id)}] has no place called "${name}"${ps.length ? ` — its places: ${ps.map((x) => nameWords(x.name)).join(", ")}` : " (it has no named places)"}` };
      return at(e, p);
    }
    const thing = (x: Entity): Destination | { refusal: string } => {
      const ps = switchedOff(this.a.entities, x.id) ? [] : this.a.placesOn(x);
      const p = ps.find((y) => y.name === "entrance") ?? ps.find((y) => y.kind === "door");
      return p ? at(x, p) : this.besideThing(x, now);
    };
    const e = ents.find((x) => ci(x.id, q));
    if (e) return thing(e);
    const hits: Destination[] = [];
    for (const p of this.a.worldPlaces()) if (names(p, q)) hits.push(destinationOf(AgentPlaces.WORLD_HOLDER, p));
    for (const x of ents) for (const p of switchedOff(this.a.entities, x.id) ? [] : this.a.placesOn(x)) {
      if (!names(p, q)) continue;
      const d = at(x, p);
      if (!("refusal" in d)) hits.push(d);
    }
    if (hits.length) return hits.sort((a, b) => Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z))[0];
    { const tr = this.a.thingRef(q); if ("refusal" in tr) return tr;
      if ("id" in tr) { const x = ents.find((y) => y.id === tr.id); if (x) return thing(x); } }
    for (const p of this.a.people.values()) {
      if (!isNamed(q, p.id)) continue;
      const xyz = posePosition(p.pose);
      if (!xyz) return { refusal: `${nameShown(p.id)}'s position is not known yet` };
      const [x, root, z] = xyz, d = Math.hypot(me.x - x, me.z - z), back = d > 0.01 ? Math.min(0.9, d) / d : 0;
      return { x: x + (me.x - x) * back, y: root, z: z + (me.z - z) * back, reach: 0.6, label: nameShown(p.id),
        above: RAGDOLL_ROOT_DROP + 0.05, bodyAt: { x, z } };
    }
    const known = this.a.placesNear().map((x) => x.ref);
    return { refusal: `nothing here is called "${q}"${known.length ? ` — named places: ${known.slice(0, 16).join(", ")}${known.length > 16 ? ` and ${known.length - 16} more (move {to: "?"} lists them all, nearest 200; "?<text>" narrows)` : ""}` : ""}` };
  }

  private besideThing(x: Entity, now = Date.now(), depth = 0): Destination | { refusal: string } {
    const me = this.a.pos, box = footprint(this.a.replica?.st, x.id), w = this.a.worldPointOf(x.id, now);
    const at = "pos" in w ? w.pos : box ? [(box.min[0] + box.max[0]) / 2, box.min[1], (box.min[2] + box.max[2]) / 2] : null;
    if (!at) return { refusal: `can't tell where [${this.a.refName(x.id)}] stands now — ${"why" in w ? `${w.why}${partHint(w.why)}` : "no frame"}` };
    let px = at[0], pz = at[2], off = THING_STOP;
    if (box) {
      const nx = Math.min(box.max[0], Math.max(box.min[0], me.x)), nz = Math.min(box.max[2], Math.max(box.min[2], me.z));
      if (Math.hypot(me.x - nx, me.z - nz) > 1e-6) { px = nx; pz = nz; off = THING_STANDOFF; }
    }
    const d = Math.hypot(me.x - px, me.z - pz), back = d > 0.01 ? Math.min(off, d) / d : 0;
    const dest: Destination = { x: px + (me.x - px) * back, y: box ? box.min[1] : at[1], z: pz + (me.z - pz) * back, reach: 0.6, label: `[${this.a.refName(x.id)}]` };
    const under = box && depth < 4 ? this.supportOf(x.id, box) : null;
    if (under) { const ob = this.besideThing(under, now, depth + 1); if (!("refusal" in ob)) dest.orBeside = { ...ob, label: dest.label }; }
    return dest;
  }

  private supportOf(id: string, box: { min: number[]; max: number[] }): Entity | null {
    const st = this.a.replica?.st;
    const rides = (k: string) => { for (let c: string | undefined = k, n = 0; c && n < 33; n++) { if (c === id) return true; const p: unknown = st?.entities?.[c]?.c?.parent?.to; c = typeof p === "string" ? p : undefined; } return false; };
    let best: Entity | null = null, top = -Infinity;
    for (const e of this.a.entities.values()) {
      if (rides(e.id) || switchedOff(this.a.entities, e.id)) continue;
      const b = footprint(st, e.id);
      if (!b || b.max[0] <= box.min[0] || b.min[0] >= box.max[0] || b.max[2] <= box.min[2] || b.min[2] >= box.max[2]) continue;
      if (Math.abs(b.max[1] - box.min[1]) <= 0.03 && b.max[1] > top) { best = e; top = b.max[1]; }
    }
    return best;
  }

  /** Where a thing stands in the world now: its effective transform (a child's parent chain, any motion), or why that
   *  can't be worked out. Never its saved `pos` in its place: for a child, that is its offset from its parent. */
  worldPointOf(id: string, now = Date.now()): { pos: [number, number, number] } | { why: string } {
    const f = this.a.eff(id, now);
    return f.ok ? { pos: f.pos } : { why: f.why };
  }

  private placeEdits: Promise<unknown> = Promise.resolve();

  /** Name a spot (the body's own by default) as a place on a thing, in its
   *  `places` component and frame. `remove` retires a name (null also hides a
   *  model-declared one). `at` may omit y: the floor there nearest the body's
   *  height. `description` for a place that is there already (on the thing it would be named on, or @world), with no `at`, writes the words and leaves it where it is.
   *  A place that is moved keeps the words it had. Answers once the world accepts or refuses it. */
  namePlace(name: string, opts: { on?: string; label?: string; description?: string; remove?: boolean; at?: { x: number; z: number; y?: number } } = {}): Promise<ActResult> {
    const run = this.placeEdits.then(() => this.namePlaceNow(name, opts));
    this.placeEdits = run.catch(() => {});
    return run;
  }

  /** For a name that was found nowhere: read the models nothing has had a reason to read (a thing that moves or isn't solid),
   *  nearest first, since a room of theirs may have it. How many are left unread. */
  async readRooms(): Promise<number> {
    const st = this.a.replica?.st, me = this.a.pos, far = (e: Entity) => (isFiniteVec3(e.pos) ? Math.hypot(e.pos[0] - me.x, e.pos[2] - me.z) : Infinity);
    const unread = () => [...new Set([...this.a.entities.values()].filter((e) => e.model && !this.a.modelRead(e.model) && !switchedOff(this.a.entities, e.id) && !(st?.entities?.[e.id] && unseenBy(st, e.id))).sort((a, b) => far(a) - far(b)).map((e) => e.model as string))];
    await Promise.all(unread().slice(0, READ_MAX).map((m) => this.a.readModel(m)));
    return unread().length;
  }

  /** Words for a place that is there already: only them, so it stays where it is, and one of the model's own stays the model's. */
  private async describePlace(id: string, key: string, opts: { label?: string; description?: string }): Promise<ActResult> {
    const nm = id === WORLD_ENTITY ? id : this.a.refName(id), t0 = Date.now(), before = opts.description;
    const r: any = await this.a.sendOps([OP.set(id, "places", { [key]: { description: opts.description, ...(opts.label ? { label: labelOf(opts.label) } : {}) } }, { merge: true })]);
    const no = this.notWritten(r, key, id); if (no) return no;
    while (Date.now() - t0 < 3000 && (this.entryOf(id, key) as any)?.description !== before) await new Promise((res) => setTimeout(res, 50));
    const e = this.a.entities.get(id), named = id === WORLD_ENTITY || !!e && this.placesOn(e).some((p) => p.name === key), did = opts.description!.trim() ? "described" : "took the words off";
    return done(named ? `${did} "${key}" on [${nm}]; it stays where it is${opts.description!.trim() ? ` — look {at: "${nm}/${key}"} tells it` : ""}`
      : `${did} "${key}" on [${nm}], but it has no position and the model declares no place of that name, so the words name nothing now — name_place with x and z gives it one`);
  }
  private entryOf(id: string, key: string): unknown {
    const e = this.a.entities.get(id), ps: any = id === WORLD_ENTITY ? this.a.replica?.st?.entities?.[WORLD_ENTITY]?.c?.places : e && recordComponents(e).places;
    return ps?.[key];
  }
  private notWritten(r: any, name: string, id: string): ActResult | null {
    if (r && !r.ok && (r.refused?.code === "timeout" || r.refused?.code === "no-answer"))
      return refused(`"${name}" was sent, but the world didn't answer, so whether it landed is unknown — look, or [${this.a.refName(id)}]'s places component, will show it`);
    return r && !r.ok ? refused(`not named — the world refused: ${r.refused?.reason ?? r.refused?.code ?? JSON.stringify(r.refused ?? r)}`) : null;
  }

  private async namePlaceNow(name: string, opts: { on?: string; label?: string; description?: string; remove?: boolean; at?: { x: number; z: number; y?: number } }): Promise<ActResult> {
    if (!/^[A-Za-z0-9_][A-Za-z0-9_ .:'-]{0,47}$/.test(name)) return refused("a place name is 1-48 letters, digits, spaces, _ . : ' or -, starting with a letter, digit or _");
    let w: number[];
    if (opts.at) {
      const { x, z } = opts.at;
      const feetY = this.a.feetY(this.a.isSlumped());
      const ground = (wx: number, wz: number) => this.a.groundAt(wx, wz, feetY);
      const y = opts.at.y ?? inWorld(this.a.world, () => standOn({ x, y: feetY, z }, ground)) ?? ground(x, z);
      w = [x, y, z];
    } else w = [this.a.pos.x, this.a.pos.y, this.a.pos.z];
    const now = Date.now();
    let target: { id: string; h: PlaceHolder | null; had: unknown } | null = null;
    const ofEntity = (e: Entity) => ({ id: e.id, h: this.placeHolder(e, now), had: recordComponents(e).places });
    const ofWorld = () => ({ id: WORLD_ENTITY, h: AgentPlaces.WORLD_HOLDER, had: this.a.replica?.st?.entities?.[WORLD_ENTITY]?.c?.places });
    if (opts.on) {
      if (opts.on === WORLD_ENTITY) target = ofWorld();
      else {
        const e = [...this.a.entities.values()].find((x) => x.id.toLowerCase() === opts.on!.toLowerCase());
        if (e) target = ofEntity(e);
      }
    } else {
      const inId = this.a.placesAt(w)[0]?.entity.id;
      const inE = inId && inId !== WORLD_ENTITY ? this.a.entities.get(inId) : undefined;
      if (inE) target = ofEntity(inE);
      else if (inId === WORLD_ENTITY) target = ofWorld();
      else {
        let best = Infinity;
        for (const x of this.a.entities.values()) {
          if (!x.model || switchedOff(this.a.entities, x.id)) continue;
          const h = this.placeHolder(x, now);
          if (!h) continue;
          const d = Math.hypot(h.pos[0] - w[0], h.pos[2] - w[2]);
          if (d < best && d <= 15) { best = d; target = ofEntity(x); }
        }
      }
    }
    // words go to a place on the thing a spot would be named on anyway, or on @world. One that isn't found there is never taken
    // for a new spot here while it may be somewhere else, or on a thing whose model can't be read
    if (opts.description !== undefined && !opts.at && !opts.remove) {
      const at = target?.id, e = at === undefined ? undefined : this.a.entities.get(at);
      const unread = e?.model ? await this.a.readModel(e.model) : null;
      for (const id of opts.on ? [at] : [at, WORLD_ENTITY]) { if (id === undefined) continue;
        const ps = id === WORLD_ENTITY ? this.a.worldPlaces() : this.placesOn(this.a.entities.get(id) as Entity), p = ps.find((x) => x.name === name) ?? ps.find((x) => names(x, name));
        if (p) return this.describePlace(id, p.name, opts);
        const kept: any = this.entryOf(id, name);   // placesOn leaves out a hidden one, and words over a place the model doesn't declare
        if (kept === null) return refused(`"${name}" on [${id === WORLD_ENTITY ? id : this.a.refName(id)}] is hidden, and nothing was written — act {verb: "set", args: {id: "${id}", component: "places", merge: true, value: {"${name}": null}}} brings the model's own back`);
        if (kept && !placed(kept)) return this.describePlace(id, name, opts); }
      if (e && unread) return refused(`the model of [${this.a.refName(e.id)}] can't be read here (${unread}), so whether it has a place called "${name}" isn't known, and nothing was written — if it does, act {verb: "set", args: {id: "${e.id}", component: "places", merge: true, value: {"${name}": {description: "…"}}}} writes the words; x and z name a new spot`);
      const there = opts.on ? [] : this.placeHolders().flatMap((x) => x.ps.filter((p) => names(p, name)).map((p) => `${this.a.refName(x.id)}/${nameWords(p.name)}`));
      if (there.length) return refused(`"${name}" isn't where you stand, but there ${there.length === 1 ? "is" : "are"} ${there.slice(0, 8).join(", ")}${there.length > 8 ? ` and ${there.length - 8} more` : ""}; nothing was written — say whose with on, or give x and z to name a new spot here`);
    }
    if (!target) return refused(opts.on ? `no thing called "${opts.on}" here` : "no placed thing within 15m to hang the name on — pass on: <thing id> (or on: \"@world\")");
    const h = target.h;
    if (!h) return refused(`where [${this.a.refName(target.id)}] is right now cannot be worked out, so a spot on it cannot be named — try again when it rests`);
    const t0 = Date.now(), id = target.id;
    const placesNow = () => id === WORLD_ENTITY ? this.a.replica?.st?.entities?.[WORLD_ENTITY]?.c?.places
      : (this.a.entities.get(id) ? recordComponents(this.a.entities.get(id) as Entity).places : undefined);
    let had = target.had, cur: Record<string, unknown> = {}, r: any, replace = false;
    for (let attempt = 0; ; attempt++) {
      cur = (had && typeof had === "object" && !Array.isArray(had)) ? { ...(had as Record<string, unknown>) } : {};
      replace = !!opts.remove || Object.prototype.hasOwnProperty.call(cur, name);
      if (opts.remove) {
        cur[name] = null;
      } else {
        const l = toLocal(h, w).map((v) => Math.round(v * 1000) / 1000);
        const e = this.a.entities.get(id), was = (id === WORLD_ENTITY ? this.a.worldPlaces() : e ? this.placesOn(e) : []).find((p) => p.name === name);
        const old: any = cur[name] ?? {};   // its own words first: laid over a model that isn't read yet, placesOn doesn't have them
        const label = (opts.label && labelOf(opts.label)) || old.label || (was?.label !== was?.name.replace(/_/g, " ") ? was?.label : undefined), description = opts.description ?? old.description ?? was?.description;
        cur[name] = { at: l, ...(label ? { label } : {}), ...(description !== undefined ? { description } : {}) };
      }
      // an ordinary set of the places component, through the authority (rights, the gate and undo apply). Adding a name
      // merges just that name (RFC 7396); retiring one replaces the bag with the name held as null (a merge's null would
      // let a model-declared name back in), as re-pointing does. That replace is PINNED to the bag it read (expect,
      // §3a): if someone wrote a name in between, it is refused as `changed` and rebuilt from the bag as it now is
      const op = replace ? OP.set(id, "places", cur) : OP.set(id, "places", { [name]: cur[name] }, { merge: true });
      const pin = replace ? { expect: [{ id: op.args.id, component: op.args.component, ...(had !== undefined ? { value: had } : {}) }] } : {};
      r = await this.a.sendOps([op], pin);
      if (!(replace && r && !r.ok && r.refused?.code === "changed" && attempt < 4)) break;
      for (const until = Date.now() + 1000; Date.now() < until && JSON.stringify(placesNow()) === JSON.stringify(had);) await new Promise((res) => setTimeout(res, 50));
      had = placesNow();
    }
    const no = this.notWritten(r, name, id); if (no) return no;
    for (const deadline = t0 + 3000; Date.now() < deadline;) {
      if (JSON.stringify(this.entryOf(id, name) ?? null) === JSON.stringify(cur[name] ?? null)) {
        { const nm = id === WORLD_ENTITY ? id : this.a.refName(id);
          const d = opts.remove ? null : this.destination(`${nm}/${name}`);
          return done(opts.remove ? `retired "${name}" on [${nm}]` : d && "refusal" in d ? `named this spot "${name}" on [${nm}], but move {to: "${nm}/${name}"} doesn't reach it now: ${d.refusal}`
            : `named this spot "${name}" on [${nm}] — move {to: "${nm}/${name}"} reaches it`); }
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    return done(`sent "${name}" to [${id}], but the world has not confirmed it yet — look will show it once it lands`);
  }
}
