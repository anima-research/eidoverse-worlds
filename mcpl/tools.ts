import { bodyOf } from "../shared/components.js";
import { describeBody, socketRole } from "../shared/socket-body.js";
import { dec as decName, enc as encId } from "../shared/protocol/names.js";
import { actorName } from "../shared/protocol/names.js";
import { refusalText, warningText, touchWords } from "../shared/protocol/refusal.js";
import { shapeable } from "../shared/terrain-shape.js";
import { readdirSync } from "node:fs";
import sharp from "sharp";
import { validatePose, validateTracks, tracksSpan, poseReport, HUMANOID_BONES, mergePose, puppetPose } from "../shared/humanoid.js";
import { rigBonesFor, contactsFor, bodyTagsFor } from "./rig-bones.ts";
/** How long the door waits on one world-server read before the tool answers as failed (a hung server never holds a turn). */
export const HTTP_READ_MS = 10_000;
const READ = () => ({ signal: AbortSignal.timeout(HTTP_READ_MS) });
const okJson = async (r: Response) => { if (!r.ok) throw new Error(`the world server answered ${r.status}`); return r.json(); };
const readWhy = (e: unknown, what: string) => (e as Error)?.name === "TimeoutError"
  ? `the world's server didn't send ${what} within ${HTTP_READ_MS / 1000} s; calling again may work`
  : `couldn't read ${what} from the world's server (${(e as Error)?.message || "no reason given"}); calling again may work`;
import { CONTACT_POINTS, MAX_CONTACT_POINTS, MAX_CONTACT_TAGS, canonicalPoint } from "../shared/contact.js";
import { LOCOMOTION_SLOTS } from "../shared/clip-defs.js";
import { readBake, bakeStanding } from "../shared/gi-bake.js";
import { foldOfView } from "../shared/zone.js";
import { inspectSchema, editOps, describeSchema, faceSchema, absentWord } from "../shared/edit-schema.js";
import { qFromEuler, rotOrderOf, rotDegOf, R2D } from "../shared/euler.js";
import { qFromYaw } from "../shared/rot.js";
import * as OP from "../shared/requests.js";
import { REDACTED } from "../shared/protocol/fold.js";
import { childrenOf, kindHint } from "../shared/hierarchy.js";
import { WORLD_ID, worldSchema, worldEditOps, describeWorld } from "../shared/world-entity.js";
/** Where a GI volume's stored bake stands, as its card says it (shared/gi-bake.js), or null when its file can't be asked for now. */
const bakeAt = async (ag: any, id: string, address: unknown) => {
  if (typeof address !== "string") return { is: "none" };
  let file: any;
  try { const r = await fetch(`${ag.httpBase}/eido/sha256/${address.slice(7)}`, { headers: ag.readHeaders, ...READ() }); if (r.status >= 500) return null;
    file = r.ok ? readBake(new Uint8Array(await r.arrayBuffer()), address) : { error: "its file is not on this server" }; } catch { return null; }
  return bakeStanding(foldOfView(ag.st), id, file);
};
const foldWorld = (ag: any): Record<string, any> => {
  const out: Record<string, any> = {};
  for (const id of ag.foldedIds()) { const r = ag.foldRecord(id); if (r) out[id] = r; }
  return out;
};
import { type ActResult, type WorldAgent, WALK_ARGS_REASON } from "./agent.ts";
import type { Destination } from "../shared/places.js";
import { normalizeShotFrame, normalizeShotQuality, shotRenderLine, SHOT_QUALITY } from "../shared/shot-frame.js";
import { envName, oldRouteOf } from "../shared/shims.js";
import { shown } from "../shared/shown.js";
import { partHint } from "./effective.ts";
import { DEFAULT_HOST_VISION_BUDGET, resolveVisionConfig, validateAgentVisionSettings, formatDeliveredSize } from "../shared/vision.js";
import { fetchHostVisionBudget, mergeVisionSettings, type AgentVisionSettings } from "./vision-store.ts";
const keyRefused = (status: number) => status === 403
  ? "this world shows its state only to the people it lets in; it read this body's key and doesn't let this body in (403). Calling again won't change that: the world's owners decide who comes in"
  : "this world shows its state only to the people it lets in, and it didn't take this body's read key (401). Calling again won't change that: the host's operator issues this body's key, and the world's owners decide who comes in";

type ToolAgent = WorldAgent;

export type ToolCtx = {
  agent: WorldAgent;
  attached?: () => boolean;
  /** can ambient activity digests reach this host on their own (a channel
   *  host), or must they be held for the next poll? */
  canPush: () => boolean;
  /** digests held for a push-less host — handed over on the next activity call */
  heldActivity: string[];
  /** the catch_up position — per attachment, reset on travel */
  cursor: { caughtUpTo: number | null };
  /** persist the avatar choice for this identity (outlives the session) */
  rememberAvatar?: (path: string) => void;
  /** persist the applied activity/talk-at/wake-on-say/maxHearingRadius dials for this identity */
  rememberActivity?: (cfg: { pulseSec?: number; radiusM?: number; talkAt?: boolean; wakeOnSay?: boolean; maxHearingRadius?: number | null }) => void;
  /** read persisted agent vision settings (Layer 2) */
  getVision?: () => AgentVisionSettings;
  /** update persisted agent vision settings (Layer 2) */
  setVision?: (patch: unknown) => { ok: true; settings: AgentVisionSettings } | { ok: false; error: string };
  /** session-machinery travel; absent = the authority does not offer it */
  travel?: (world: string) => Promise<{ content: { type: string; text: string }[]; isError?: boolean }>;
  /** session-machinery leave (#58); absent = the authority does not offer it */
  leave?: () => Promise<{ content: { type: string; text: string }[]; isError?: boolean }>;
  /** a stop sent after this call has arrived and waits behind it, so this call starts no walk */
  stopWaiting?: () => boolean;
  /** effective lane-state header for `look` (#58) */
  laneLine?: () => string;
  /** the authority's RFC-005 join policy for THIS credential (travel's own gate), so `worlds` can say where the
   *  agent may go. Absent = no policy vocabulary (stdio fronts one world). */
  worldPolicy?: { canJoin: (world: string) => boolean; canFound: boolean };
};

/** The longest message a tool call may be, at either door. The websocket door (net-server.ts) takes a message of at most
 *  16 MiB: Bun's own cap, since the `ws` it gives a server has no maxPayload. The stdio door (server.ts) is given the same
 *  (the sdk's own default is 10 MiB a line). Past it either door closes the connection, so the call is never answered. */
export const TOOL_MESSAGE_BYTES = 16 * 1024 * 1024;
/** The largest file upload {data} carries: its base64 rides one tool call. 64 KiB of the message is kept for everything
 *  but the data, as the screenshot path keeps it (server/screenshots.ts MAX_PNG). The world server's own caps
 *  (UPLOAD_CAP_MB, IMAGE_CAP_MB) are its to say: its refusal is relayed. */
export const UPLOAD_DATA_BYTES = Math.floor((TOOL_MESSAGE_BYTES - 64 * 1024) / 4) * 3;
const UPLOAD_DATA_MB = Math.floor(UPLOAD_DATA_BYTES / 1e6);

/** How a tool that takes a thing reads the name it is given (agent.ts thingRef; R 10-17: say it in every such tool). */
export const THING_NAMES = "id, label, or a unique id prefix (4+); a shared label is refused with candidates";
const named = (args: string) => ` ${args}: a thing's ${THING_NAMES}.`;

const TOOL_ROWS = [
  { name: "body_state", description: "Perceive your body or another present participant (who; omitted or 'self' means you). Default summary reports body-mode, the clip playing, the named poses held (wings-folded), position, held poses/reaches and freshness; for yourself it also carries incoming (active reaches aimed at your body: from, limb, point, freshness, contact, state: contact|out_of_range|tracking) and flight: where the sky has left you (altitude, heading, airspeed, stamina, how far your best glide reaches, which layer is flying) — or that you are falling, or on the ground. detail:'bones' adds published quaternions and derived world joint positions; 'contacts' adds that body's advertised named world-space contact points (with tier, tags, anchor, outward normals, self-relative positions and ready-to-use reach targets; a tier is the author's default label — the wearer's gates decide, and a wearer may override a tier on a body they wear); 'all' includes both (and for yourself evaluates incoming reaches through the IK solver so contact vs out_of_range vs tracking is measured directly). Optional window_ms (0–5000) measures reconstructed joint motion and endpoint residuals over a short window; a snapshot alone does not measure stability. Optional points filters contacts by name; optional tags filters contacts by VRChat-style tag (built-in family: head, torso, hand/hand_l/hand_r, foot/foot_l/foot_r, finger/finger_l/finger_r, plus author tags like 'wing'). Geometry evaluates the shared VRMA posture clips, published bone rotations and dependent limb reaches. meetings lists the limbs of this body and somebody else's that reach for each other: state holding (you're holding hands), apart (with how far, sideways and in height) or unknown (with why). Missing clips or unresolved/cyclic reach dependencies return incomplete geometry. Reading never moves or touches anyone. Use returned reachTarget with reach to track a named point; use selfPosition to plan offsets around your own body. root is {position, yaw, forward}. Its yaw is the body's heading in degrees, from -180 to 180. At 0 the body faces +Z, and at 90 it faces +X. Before agent tools took degrees, this yaw was in radians. Its forward is the same direction as a vector. The heading under flight is a compass bearing instead: 0 is north (-Z) and 90 is east (+X).", inputSchema: { type: "object", properties: { who: { type: "string" }, detail: { type: "string", enum: ["summary", "bones", "contacts", "all"] }, points: { type: "array", items: { type: "string" }, maxItems: MAX_CONTACT_POINTS }, tags: { type: "array", items: { type: "string" }, maxItems: MAX_CONTACT_TAGS }, window_ms: { type: "integer", minimum: 0, maximum: 5000 } } } },
  { name: "look", description: "Text-tier perception: where you are, who's present and what they're doing, nearby placed things with distance/bearing (and in large worlds, farther things summarized by 64 m patch and named place), and chat since you last looked. When the world offers a guide, a line names it and its content version when you joined, to compare with the copy you last read.", inputSchema: { type: "object", properties: {} } },
  { name: "screenshot", description: "A rendered image from the world (spectator browser on a GPU host). Slower than look — use when spatial/visual detail matters. view: 'first' (default) is your avatar's eyes — you are not in frame; 'third' is an over-the-shoulder chase view — your body and what's ahead of it; 'selfie' faces you from in front — your avatar, framed. at: a placed thing's id frames THAT thing instead — seen from where you stand, fitted to its bounds (to check what you built without walking to it). Optional framing (#226): pitch (first only) tilts your gaze in degrees, + up / − down (default ≈ −4; try −60 to see what's at your feet); dist and height (third/selfie) set the camera's flat distance from you and its height above your feet in metres (defaults third 3.4/2.1, selfie 2.6/1.6). Optional per-call resolution & format (Layer 3 override — changes nothing stored): width (64–3840; 16:9 height derived when height_px omitted), height_px (64–3840), format ('png'|'jpeg'|'webp'). Host GPU budget clamps last and replies report the actual delivered size. renderer: 'auto' (default) prefers a native Unreal renderer serving this world, else a browser one; 'browser' or 'unreal' asks for that one only. quality: low, medium, high or ultra. It asks a browser renderer to draw this one picture at that quality tier: its post effects, anti-aliasing, shadows and GI. Without it, the renderer uses its own settings. The reply says what was drawn, and which effects of the world this quality leaves out. A world that admits only people listed answers its own people only." + named("at"), inputSchema: { type: "object", properties: { view: { type: "string", enum: ["first", "third", "selfie"] }, at: { type: "string", description: "id of a placed thing to frame (overrides view)" }, renderer: { type: "string", enum: ["auto", "browser", "unreal"] }, quality: { type: "string", enum: SHOT_QUALITY, description: "a browser renderer's quality tier for this picture" }, pitch: { type: "number", minimum: -85, maximum: 85, description: "view first: your gaze's tilt in degrees, + up / − down" }, dist: { type: "number", minimum: 0.5, maximum: 30 }, height: { type: "number", minimum: 0, maximum: 30 }, width: { type: "number", minimum: 64, maximum: 3840, description: "per-call width in pixels (16:9 height derived when height_px omitted)" }, height_px: { type: "number", minimum: 64, maximum: 3840, description: "per-call height in pixels" }, format: { type: "string", enum: ["png", "jpeg", "webp"], description: "per-call image format" } } } },
  { name: "vision", description: "Your vision settings — read or update mode ('on-demand' default, 'per-wake', 'stream') and per-mode resolution/format/fps presets (Layer 2 persisted store). Call with no arguments to inspect the merged effective configuration, which layer ('default' | 'agent' | 'budget-clamp') each field came from, live host GPU budget headroom, and estimated vision token spend (tokens/frame and tokens/hour). stream is off by default and requires explicit opt-in plus GPU budget admission.", inputSchema: { type: "object", properties: { mode: { type: "string", enum: ["on-demand", "per-wake", "stream"] }, presets: { type: "object", description: "per-mode presets keyed by 'on-demand', 'per-wake', and/or 'stream' ({ width?, height?, format?, fps?, coalesceMs? })" } } } },
  { name: "move", description: "Move your body somewhere. to is a point ([x, y, z]: y picks the floor there — the place to stand nearest that height, no more than a step (the mover's, 0.8 m) above it, so 0 is a ground floor and an upper storey's floor height is that storey; from a griddled building's upper storey a walk stays on that storey, so a y meaning another floor (another storey, another building's, the ground) or no floor is refused; from anywhere else, a y no floor matches arrives on the nearest one under it and the reply says which; [x, z]: your own storey if the destination has one, else its lowest floor) or a NAME, tried in this order: \"thing/place\" (e.g. \"lookout/balcony\"; \"@world/<place>\" for a place on no thing), a placed thing's id alone (its entrance or door, when it names one; else you walk up to it and stop beside it), a place's name or label alone (\"reading room\": the nearest one), a thing's label (the same as its id), then a participant here (you stop just short of them, on your side) — so a person named like a thing or a place never captures the walk. Places are a model's own (its file's rooms, doors, seats, arrivals) and its places component (name_place writes it); look lists the nearest, and to: \"?\" lists them all, nearest 200 (no move; \"?<text>\" lists only those whose name or label holds the text). mode: \"walk\" (default; run: true runs): the authority's move {to} — your body is the authority's body: it walks there in steps the authority accepts (about 6 m/s, not through what it calls solid), so a wall stops you where it stands and the reply is an error saying why; placed models are solid, as they are to people: you stand on their floors, climb their stairs and are stopped by their walls and furniture — and the walk routes through them (round furniture, through doorways, up and down stairs, onto other storeys); griddled structures route through their doors and arches; a destination with nowhere to stand, or no way there (sealed, oversized, conflicting), is refused before a step, with the reason, and a walk something unexpected stops ends early and says where; after a flight, a seat or a drag it re-arrives you where you are (a teleport, on the record). Things you hold come with you. Default arrival tolerance is 0.01m, so short positioning moves are honored; tolerance (0–0.4 metres) changes how close to the requested point counts as arrived (destination accuracy, not distance from another body). mode: \"fly\" (behind the world's fly grant, whatever the body; wings flap if any bone is named L_Wing_Upper, L_Wing_Lower, R_Wing_Upper or R_Wing_Lower, then _1, _2 outward): with nothing else, you take off (refused with folded wings — anim {stop: \"wings-folded\"} opens them — or a limp body; the launch costs stamina); altitude climbs to that many metres (THE expensive verb: 1 stamina per metre, refilled only on the ground at 0.5/s; an empty pool stops you where it ran out, and the reply says winded); to glides there, free, trading altitude for distance on the published polar — short of range you land SHORT, honestly, where the polar runs out, and the reply says by how much. Landing is act {verb: \"land\", args: {to}}; body_state reports altitude, heading, airspeed and stamina. READ THE REPLY: it is your only feedback on where you are." + named("to, when a thing"), inputSchema: { type: "object", properties: { to: { anyOf: [{ type: "array", items: { type: "number" }, minItems: 2, maxItems: 3 }, { type: "string", description: "a named place (\"thing/place\", a place's name or label), a thing's id or label, a person's name, or \"?\" for the list of named places (\"?<text>\" narrows it)" }] }, mode: { type: "string", enum: ["walk", "fly"] }, altitude: { type: "number", description: "fly: climb to this many metres" }, run: { type: "boolean" }, tolerance: { type: "number", minimum: 0, maximum: 0.4 } } } },
  { name: "name_place", description: "Give a spot a name, so you and everyone else can move {to} it by name. Names where you stand (or x/z, with y optional: the floor there nearest your height), on the thing you are in or the nearest placed thing (or `on`), in that thing's own frame — it moves with it. Written to the thing's `places` component as an ordinary set through the authority (builder rights, undo; answers once the world accepts or refuses it): a name can be added, re-pointed or retired any time, and covers places the model itself declares. remove: true retires a name." + named("on"), inputSchema: { type: "object", properties: { name: { type: "string" }, label: { type: "string", description: "how it reads, e.g. \"the window seat\"" }, on: { type: "string", description: "the thing's id; default: the thing you are in, else the nearest within 15m" }, x: { type: "number" }, y: { type: "number" }, z: { type: "number" }, remove: { type: "boolean" } }, required: ["name"] } },
  { name: "face", description: "Turn to face a point (x,z) or a participant/entity id (target)." + named("target, when a thing"), inputSchema: { type: "object", properties: { x: { type: "number" }, z: { type: "number" }, target: { type: "string" } } } },
  { name: "stop", description: "Stop walking.", inputSchema: { type: "object", properties: {} } },
  { name: "unstuck", description: "Gets your body out of something that holds it. Something holds you when the walker would push you out of where you stand, when your feet aren't on the ground under them, or when your feet are inside a box. Then it first tries to lift you onto the lowest top above you that has room for your body. If no top is in reach, it moves you to a free spot nearby whose ground is within a step of your height. Otherwise you stay where you are, and the reply says you're not stuck. Walls and a roof around you don't hold you, and neither does the inside of a mesh (a closed room or a boulder): respawn is the way out of those. The authority judges the move as an ordinary walk, so the move is at most 4 m. The tool doesn't work while you are seated, flying, swimming or in the air. If it fails, use respawn.", inputSchema: { type: "object", properties: {} } },
  { name: "respawn", description: "Sends you back to this world's arrival place. A fall out of the world sends you there too. It is a teleport, and the world records it. The authority is asked first, and you move only if it agrees. It refuses while you hold something, because a teleport can't carry things. A respawn ends a walk, a flight or a ragdoll. It doesn't work while you are seated: vacate first.", inputSchema: { type: "object", properties: {} } },
  { name: "say", description: "Say something in world chat (bubble over your head, persisted). Equivalent to publishing on the world channel. To get someone's attention write @ and their whole name, or pass `to`: a bare name pings nobody. Optional spoken-say trio (spoken+utt, t0 optional): display/continuation metadata marking this say as voice-performed by your live voice leg — it does NOT prove performance (the authenticated attest/performed receipt path is the only performance truth). The trio travels together or the server refuses loudly.", inputSchema: { type: "object", properties: { to: { type: "string", description: "a participant id or name: the say is addressed to them (the client sends this too; it is logged)" }, spoken: { type: "boolean", description: "true = a live voice leg is performing this say (display metadata only)" }, utt: { type: "integer", minimum: 0, description: "utterance counter: author-controlled display/continuation metadata (does NOT prove performance)" }, t0: { type: "number", description: "performance start, epoch ms (optional, finite)" }, text: { type: "string" } }, required: ["text"] }, _meta: { "mcpl/streamInput": "text" } },
  { name: "catch_up", description: "What was said here while you were not thinking. Speech is arrival-only: it returns chat said since you arrived plus your own local transcript from earlier visits here (anything said before your first visit or while you were away requires readChat; only the owner and readChat holders read further back); omit `since` to continue from where you last caught up. Sequence numbers match the world log (#N in world_history). Use when a conversation refers to something said while you were here that you have no memory of.", inputSchema: { type: "object", properties: { since: { type: "number" }, limit: { type: "number" } } } },
  { name: "activity", description: "Your ambient-activity, hearing, and wake dials. While something is happening within radius_m of you (speech, movement, gestures, arrivals, building), you receive one digest per pulse_sec window on the world channel, tagged \"activity\" with metadata {activity: true} — never as a mention. Call with no arguments to see your current settings. pulse_sec (10–3600 seconds, 0 = off) and radius_m (1–200) control digests; talk_at (boolean, default true) toggles waking when someone nearby faces and speaks to you without `@name` (explicit mentions always wake; when false, your pose publishes talkAt:false so you don't swallow the facing cone for other agents); wake_on_say (boolean, default false) wakes you on every live say you hear in earshot (humans or agents, even facing away); max_hearing_radius (number in metres >= 0.5, or 0/null to turn off; alias: earmuffs) narrows your own hearing radius for voice and text without ever widening past what the world or room allows. Settings persist across sessions.", inputSchema: { type: "object", properties: { pulse_sec: { type: "number" }, radius_m: { type: "number" }, talk_at: { type: "boolean", description: "wake on nearby facing speech without @mention (default true)" }, wake_on_say: { type: "boolean", description: "wake on any heard speech in range, humans or agents (default false)" }, max_hearing_radius: { type: ["number", "null"], description: "narrow your own hearing radius in metres (>= 0.5), or 0/null to turn off" }, earmuffs: { type: ["number", "null"], description: "deprecated alias for max_hearing_radius" } } } },
  { name: "anim", description: "Play an anim on your body — a pose (one frame, only the bones it names) or a clip (more than one key): you never need to know which. By NAME: anim {name, mode?} — the built-in names are the action bar's (wave, cheer, clap, point, salute, flail, talk play once; dance, sit, sitchair, lie, stand loop) and the pose wings-folded (the folded-wing silhouette, which grounds you; it holds); a name your body doesn't know plays its default, never an error. LIVE, for ad-lib: anim {joints} sets bones now (a sparse map of bone name to [x,y,z,w] or {q, t, s}: humanoid bones by VRM name, any other bone your rig has by its own; replace:true makes it the whole pose; hold:true keeps it through walking; call anim with joints: {} to list your rig's bones), or anim {tracks, dur} plays keys (bone → [{t, q}], dur seconds; replace:true ends your held pose first). mode (default: the anim's own): once (plays, then you're back to normal) | loop (until something else happens) | hold (freezes on a frame — at seconds in, default its last — and holds until something else happens). The reply says {playing: name or \"live\", mode}. Anims are layers: a clip (a named loop or hold), a live pose (joints), the folded wings and a tracks loop each play at once, and a new one replaces only the one in its own layer (a pose struck over a sit leaves the sit playing). A loop or a hold ends when another in its layer starts, you move (joints held with hold: true are the exception), anim {stop} or you're knocked over — and you're told: stopped {name, why} (a once anim ends silently). anim {stop: true} stops every one of them, each layer, and rests in your body-mode's own anim (stand: idle, sit: the sit loop, lie: lie, swim: tread, fly: soar) — never the bind pose; the body-mode is unchanged (to stand up, declare bodyMode stand, or walk; on a seat, vacate: a declaration never takes you off it). stop: \"<name>\" stops only that layer, the rest going on (stop: \"wings-folded\" opens your wings; a name that isn't playing is a note, not an error); stop: \"live\" stops only the ad-libbed ones (joints, tracks), which replies call \"live\" — a reserved name no anim may have. ragdoll: true goes limp (walking, or anim {stop: true}, stands you back up). target plays it on SOMEONE ELSE (joints, tracks, stop or ragdoll; their consent decides). Presence only — never written to the world log. bodyMode declares your body-mode (stand | sit | lie | swim | fly | fall), for looks — e.g. fly plays the hover set while you walk; the mover sets it itself on real transitions (water, a take-off, a fall, a landing), and a declaration holds until the next one; it grants nothing (a take-off still needs the fly permission). (its old tool names, pose, animate and posture, are unknown tools now: nothing runs.)", inputSchema: { type: "object", properties: { name: { type: "string", description: "an anim by name (a pose or a clip)" }, bodyMode: { type: "string", enum: ["stand", "sit", "lie", "swim", "fly", "fall"], description: "declare your body-mode, for looks (it grants nothing)" }, mode: { type: "string", enum: ["once", "loop", "hold"], description: "default: the anim's own" }, at: { type: "number", description: "mode hold: seconds into the anim to freeze at (default its last frame)" }, joints: { type: "object", description: "live: bone → [x,y,z,w] or {q, t, s}" }, tracks: { type: "object", description: "live: bone → [{t, q}]" }, dur: { type: "number", description: "with tracks: seconds" }, replace: { type: "boolean" }, hold: { type: "boolean", description: "with joints: keep them through walking" }, target: { type: "string", description: "a participant: play it on them, not on you (their consent decides)" }, stop: { description: "true: stop every anim, each layer, and rest in your body-mode's own anim (never the bind pose; the body-mode is unchanged); a name: stop only that layer; \"live\": only the ad-libbed ones" }, ragdoll: { type: "boolean" } } } },
  { name: "reach", description: `Reach out with a hand, paw, mitten, antenna, beak, or any tagged effector — real IK / multi-aim FK: everyone sees your effector extend or aim toward the target and TRACK it (your walking, their moving) until you release it, and orient its contact frame toward the surface it meets. Two ways to aim it: (1) a contact point on a body — \`who\` (participant id; omit to touch your own body) + \`point\`, one of: ${Object.keys(CONTACT_POINTS).join(", ")} (or any contact point advertised by that body); the person you touch hears about it (they get a 'reaches toward you' event, then a 'touches' event when your effector arrives — you hear the same when someone touches you). A reach on SOMEONE ELSE is shown only if their consent allows it (class touch; intimate for chest_front, waist and hips — both behind their touch gate, which is off unless they turned it on or allow you by name): otherwise the world strips it from your pose, nobody sees it, and the reply says it was refused (never why: that is theirs). Nothing asks: if they want you to, they open it. (2) a bare point — x, y, z with \`space\`: 'world' (default, fixed), 'self' (your own root frame — moves with you), or a participant id (their root frame — tracks them). READ THE REPLY, it is your only feedback: it says whether the effector actually arrives, what limited it (joints, aim-angle, body, distance), and how far to walk if it fell short. To hold hands, reach for their hand_l or hand_r while that hand reaches for yours: the two meet between you, and both of you hear it once, and once when it ends. A reach composes over walking, sitting and held poses. If YOU (the reacher) are knocked over, your outgoing reaches are cleared. The target walking, changing posture or falling does not revoke your tracking relation. The target can clear an incoming reach right away without changing standing consent via act {verb: "consent", args: {clear: <who>|true, limb?}}, or close consent entirely ({block: <who>} / {touch: false}): the reach leaves the wire immediately and its reacher is told privately. Presence-only, never logged. release: true lets go — one limb/effector, or all of YOUR reaching effectors when no limb is named — easing back to normal animation; anyone you were touching sees it withdraw (it clears your outgoing reaches, never someone's reach toward you).`, inputSchema: { type: "object", properties: { release: { type: "boolean", description: "let go (of `limb`, or every limb)" }, limb: { type: "string", description: "effector/chain name: humanoid limbs (rightHand, leftHand, rightFoot, leftFoot) or any body-advertised reach:<name> tag (e.g. mitten_l, antenna, beak, paw_l)" }, who: { type: "string" }, point: { type: "string" }, x: { type: "number" }, y: { type: "number" }, z: { type: "number" }, space: { type: "string" }, standoff: { type: "number", description: "metres to hover off the surface (default 0.02 — resting on it)" }, palm: { type: "boolean", description: "false = don't orient the contact frame to the surface" } } } },
  { name: "occupy", description: "Get on a thing at one of its sockets (look says what each does: sit, ride, drive, stand at…): your body occupies it — swings with the swing, holds the station's anim — until you vacate (or walk; a socket may only let you go a certain way, which look and the reply say). to is the thing; pick the socket by `socket` or by `action`. The seat must be within reach (3.5 m across the ground, 1.6 m up, 1 m down: walk up first; farther is refused out-of-reach), free (one occupant each) and yours to take (its station.who); vacate first to change seats. Presence only: nothing is logged, exactly like a person's /occupy (or /sit, /ride, /drive). Putting a held THING into a socket is act {verb: \"put\", args: {id, to, socket?}}. (Its old name, attach, is refused for one release: nothing runs.)" + named("to"), inputSchema: { type: "object", properties: { to: { type: "string" }, socket: { type: "string" }, action: { type: "string" } }, required: ["to"] } },
  { name: "vacate", description: "Get off the thing you occupy (the reverse of occupy). A socket may hold you until the world lets you go (its leaveBy); the reply says so. escape: true gets you off any seat whatever it says (the one exit no seat can take away, like a person holding X). (Its old name, detach, is refused for one release: nothing runs.)", inputSchema: { type: "object", properties: { escape: { type: "boolean" } } } },
  { name: "set_avatar", description: "Change your body. Pass `avatar` as a roster name (see it with no arguments) or a full vrm path. Takes effect immediately — everyone sees you change; your position and held pose carry over. library {kind: \"avatars\"} shows the roster as a contact sheet.", inputSchema: { type: "object", properties: { avatar: { type: "string" } } } },
  { name: "library", description: "The catalog: models to place and bodies to wear. query searches the model library by keywords and returns library paths for create {model}. kind ('models' | 'avatars') with page is a contact sheet — one grid image with names under each tile, 12 per page: the placeable object library, or the wearable roster (portraits exist once a body has been worn; set_avatar puts one on). preview is one item at full size: an avatar's portrait (roster name) or a model's preview render (library filename or path). Pass one of the three.", inputSchema: { type: "object", properties: { query: { type: "string", description: "search the model library" }, kind: { type: "string", enum: ["avatars", "models"], description: "a contact sheet of this catalog" }, page: { type: "number" }, preview: { type: "string", description: "one item at full size: a roster name or a model path" } } } },
  { name: "upload", description: `Put something in the world's store and get its address back. A file: upload {data, as?, name?, catalog?}, where data is the file's bytes as base64 (a host that can pass files substitutes one into this argument, so its bytes never pass through your context) and as says what it is: "model" (default; a .glb: the reply's store/<hash>.glb is a library path, so create {model: "store/<hash>.glb"} places it, and the reply carries its build check, as measure {lib, check: true} gives it. A model is a one-off unless you say otherwise: it is stored and placed by its path, and kept out of the catalog; catalog: true lists it there for reuse, where library finds it) | "avatar" (a .vrm body, kept on the roster under name: set_avatar {avatar: name} wears it; a body already there under that name is replaced) | "image" (a PNG, JPEG or WebP: a picture component's src, or a material component's texture) | "audio" (an MP3, Ogg, WAV, WebM or M4A: a sound component's src) | "heightmap" (a grayscale PNG: the terrain component's heightmap.grid). name is the name the store keeps for it. Every kind but an avatar is stored by its content: the same bytes get the same address. A file of up to ${UPLOAD_DATA_MB} MB fits in one call; a larger one goes to the world server's POST /upload. Text: upload {text} stores a script's source and upload {effect} a particle effect document, both as act {verb: "upload"} does, with the authority's own answer (its src goes in a script:<name> component, its effect in a particles component). A refusal from the store comes back in the store's own words.`, inputSchema: { type: "object", properties: { data: { type: "string", description: "the file's bytes as base64" }, as: { type: "string", enum: ["model", "avatar", "image", "audio", "heightmap"], description: "what the file is (default model: a .glb)" }, name: { type: "string", description: "the name the store keeps for the file (an avatar's roster name)" }, catalog: { type: "boolean", description: "a model only: true lists it in the catalog for reuse (default false: a one-off, placed by its path)" }, text: { type: "string", description: "instead of data: a script's JavaScript source" }, effect: { type: "object", description: "instead of data: a particle effect document" } } } },
  { name: "create", description: "Make a new thing: the authority's create, with its exact args. model is a library path (library {query} finds one); components sets any component values in the same act (the wire's own values, as act sends them: a component's angles are radians, as act {verb: 'schema'} lists them); place {on|beside|hang|against|near|at, …} puts it somewhere in the same step (the authority solves where; see place); at is a point, [x, z] on the ground or [x, y, z] exactly, or {pos: [x, y, z], rot: [x, y, z]}: rot is degrees about X, Y and Z, the same as edit's rot.x/y/z and applied in the same order (XYZ). A heading alone is rot: [0, 90, 0], where 0 faces +Z and 90 faces +X. Radians only by name: rot_rad: [x, y, z], or a quaternion q: [x, y, z, w]. Give one rotation. With no place, at or transform, it goes on the ground 2 m in front of you. A light is a thing with a light component and no model: create {components: {light: {color: 0xffd9a0, intensity?, range?, important?: true}}} (left out, each takes the registry's default: intensity 25.93, range 10) — with nowhere said it hangs just in front of you at about eye height; color is a hex integer (0xffd9a0 warm, 0x88bbff cool, 0xff5533 red), important: true means it ALWAYS casts (outside the per-client point-light budget; every casting light has real GPU cost — save it for lights that matter); a small glowing ball marks it for people in build mode only (for a bulb everyone sees, add a small bright mesh); edit {id, set: {\"light.intensity\": 24, \"pos.y\": \"+=1\"}} dims or moves it later and act {verb: \"delete\", args: {id}} removes it. from copies: a blueprint hash (sha256:… — a unique prefix will do; blueprints lists them) places a copy of one of this world's blueprints (2 m in front of you, facing the way you face, or at; the whole tree in one act), and a thing's id duplicates it with everything attached to it, beside it or at a point: create {from: \"crate-1\", at: [4, 2]} ([x, z] keeps its height; or [x, y, z], or {pos: [x, y, z], rot}). A duplicate stays a sibling of its source, so when the source has a parent the point is in that parent's frame. Leave id out: the authority mints every id (opaque, never renamed; the reply gives its short handle, which every tool takes, as it takes a thing's label or any unique id prefix of 4+ characters). An id you choose is refused; a placeholder '$name' is accepted (refs to it in the same request resolve; act {verb: 'batch', args: {requests: [{verb, args}…]}} makes several things that refer to each other). dry: true asks without writing." + named("from (a thing to duplicate) and place's on, beside, hang, against, near, facing"), inputSchema: { type: "object", properties: { id: { type: "string" }, model: { type: "string" }, components: { type: "object" }, from: { type: "string", description: "a blueprint hash (sha256:…, a unique prefix will do) or a thing's id to duplicate" }, at: { anyOf: [{ type: "array", items: { type: "number" }, minItems: 2, maxItems: 3 }, { type: "object", properties: { pos: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 }, rot: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "degrees about X, Y, Z, as edit's rot.x/y/z (XYZ order)" }, rot_rad: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "the same rotation in radians" }, q: { type: "array", items: { type: "number" }, minItems: 4, maxItems: 4, description: "or a quaternion [x, y, z, w]" }, scale: { anyOf: [{ type: "number" }, { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 }] } } }], description: "where it goes: [x, z], [x, y, z] or {pos, rot: [x, y, z]} (degrees, as edit's rot.x/y/z; rot_rad for radians, or q; one rotation)" }, place: { type: "object" }, dry: { type: "boolean" } } } },
  { name: "place", description: "Put a thing somewhere by saying where it goes: the authority's place, with its exact args. One of on (a thing's surface), beside (next to a thing on the same support), hang (below a frame or beam; height), against (back to a wall; height, along, side), near (on the floor near a thing), at ([x, z]); then facing (a thing or [x, z]; away: true turns its back), level (which surface of an `on` target), offset ([dx, dz] on the surface), side, gap, height, along, lying (rest it on its largest face), attach (ride what it's placed on). The authority solves the numbers and says where it went. dry: true asks without writing." + named("id, on, beside, hang, against, near, facing"), inputSchema: { type: "object", properties: { id: { type: "string" }, on: { type: "string" }, beside: { type: "string" }, hang: { type: "string" }, against: { type: "string" }, near: { type: "string" }, at: { type: "array", items: { type: "number" } }, facing: {}, away: { type: "boolean" }, level: { type: "integer" }, offset: { type: "array", items: { type: "number" } }, side: {}, gap: { type: "number" }, height: { type: "number" }, along: { type: "number" }, lying: { type: "boolean" }, attach: { type: "boolean" }, dry: { type: "boolean" } }, required: ["id"] } },
  { name: "act", description: `One request, by verb — the escape hatch for verbs that have no tool of their own; answered by the world's authority itself: {ok: true, …what changed, notes, warnings} or {ok: false, refused: {code, reason, fix}}. A few verbs are answered by YOUR BODY (same reply shape, {ok, text}) before anything reaches the authority: earmuffs {radius: number | null} narrows your own hearing radius (metres >= 0.5, or null/0 off) for both voice and text without ever widening past what the world or room allows; land {to: [x, z]} descends, flares and lands there — everyone sees you come down, and afterwards your body is walking again (a fly-mode move gets you up); shove {target, strength?} knocks another body over — a physics ragdoll, directed from where YOU stand through them (walk to the right side of someone before pushing; strength 0.5–4 m/s, default 2.2), simulated by THEM on their own body and settled into a held pose everyone sees; whether a body can be knocked over is ITS owner's call (their move gate, or their allow/block list naming you), the same for every body, and the server forwards it ${bodyRangeWords()} — a refusal comes back as an error saying why. FOR YOU ALONE, on anyone, moderators and owners included: block {who} (what they say, do or send no longer reaches or wakes you, and they can't touch or move you; look still lists them, as blocked by you; apart from consent {block}, which is only about touching you), unblock {who}, mute-for-me {who} (only what they say aloud), unmute-for-me {who}; without who, who you blocked or muted. The door remembers them for you. report {who, reason: harassment|impersonation|illegal|other, words?, chat?, picture?} goes to this world's moderators who rank above them, and to the server's operator when it is about a moderator or owner, or something illegal, or nobody here could read it (chat: true adds the last 20 lines you could read, or name lines by number; picture: a PNG, JPEG or WebP as base64, up to 1 MB; dry: true shows exactly what would go, and to whom). If you moderate: reports lists those you may read, report-picture {id} shows one's picture, close-report {id} closes one. MODERATION rides here too, by NAME: kick {who, reason?} removes someone now (who is their name or identity u-…; they may come straight back — a kick interrupts, a ban {days} excludes; needs the kick permission and a rank above theirs; an owner can't be kicked); ban {who, days?, reason?, global?} disconnects them and refuses their joins (including spectating) until unban or for days — someone absent is found among the people this world has seen (whois); global: true bans them from every world on this server (server operators only); give a reason, it is shown to them and kept in the moderator's record; unban {who, global?} lifts a ban; bans {global?} lists what is in force now — bans and mutes (people who hold a moderation power may ask; the whole server's with global: true, operator only). The authority's own verbs: create {id?, model?, components?, place?} | create {from: <blueprint hash, or a thing's id to duplicate it>, at?} | set {id, component, value, merge?, base?} (a timed grant: {id: "@world", component: "roles:<id>", value: {role, for: "2h"}}; for is "30m", "2h", "1d" or "1w", up to a year) | delete {id, component?} | place {id, on|beside|hang|against|near|at, facing?, …} (the authority solves where it goes) | turn {id, axis, deg, space?, about?} | batch {requests: [{verb, args}…], label?} | use {id, action?} | say {text} | caption {id, session, n, t0, t1, text, speaker?, title?} (one line of a screen's captions, if its captioners {ids} name you) | undo {act?|label?} (your own acts; refuses what others changed since) | publish {from, name} | update {copy, to} | move {to} | grab {id, hand?, grip?} (a thing with a grabbable component, or physics {kind: 'dynamic'}; look says who may and how it's held) | put {id, pos?} or {id, to, socket?} (into a socket) | throw {id, v, pos?} | drop {id, hand?} (its grabbable may send it home, into a socket that accepts it, or leave it where you let go) | use {id} while holding it fires its grabbable.use (args {phase: 'up'}: the release) | punt {id, power?|v?} (send a loose thing beside your body into flight) | force {at: [x, y, z], radius?, power?} (a blast, builders and up, cast from anywhere: radius 0.5–30 m, default 4; power 0.2–12 m/s, default 3, falling off to nothing at the rim; each body it still pushes at ${BLAST.min} m/s or more is knocked over by its own consent, as a shove is, and only where the server would forward your shove (${bodyRangeWords()}); where the world runs physics, the nearest ${BLAST.things} loose things it pushes that hard are each punted outward unless punt's own gates refuse it (held, locked, not yours to punt), none further off taking its place) | wait (your tracked body; physics: things with physics {kind: 'dynamic'} fly when @world.physics-engine runs; grabbable makes a thing carryable, physics makes it fall) | look | inspect {id} (who made it, versions) | measure {id} | find {kind: 'model'|'blueprint', query?} | lint {id?} | history {id?, limit?, before?, after?, verbs?} | schema {component?} | help {verb?} | consent (your body's consent: bare reads it; move: true|false is your Allow being moved gate — being shoved, dragged, carried, seated; touch: true|false is your Allow being posed and touched gate — being touched, posed, or reached inside your personal space; space: 0..1.5 m (default 0.35 m, 0 = off) is your personal-space margin around your coarse body volume for coordinate reaches; allow|block|unlist: <who> puts one person on your always-yes or never list, or takes them off; a list beats the gates, block beats allow; clear: true|<who> with optional limb clears active incoming reaches aimed at you right away without changing your gates or lists) | body {to, kind: pose|anim|shove|drag|occupy|carry, spec?} (act on another body: their consent decides) | reach {who, point} (touch, if their consent allows) | inbox. A write whose verb takes dry (help {verb} lists each verb's arguments) may add dry: true to preview it; every write may add expect: [{id, component, value?}] (refused 'changed' if any isn't what you started from) and throughLock: true. undo {act: <your undo>} is redo. create/place/edit are tools of their own, and wait for the authority's answer too; delete {id} removes a thing (with its children). whois {name} finds a person's identity (u-…) here, present or not. act is the raw wire, so its angles are radians (a transform's yaw, a component's angle fields). The exception is a name that says degrees, such as turn {deg}. The tools of their own take degrees.` + named("a thing in args (id, on, beside, hang, against, near, facing, from, copy, and put's to)"), inputSchema: { type: "object", properties: { verb: { type: "string" }, args: { type: "object" } }, required: ["verb"] } },
  { name: "worlds", description: "Which worlds this server fronts that you may see, and who is embodied in each — the map for `travel`. Marks the world you are in now, each world's access mode (open: anyone comes in and builds; public: anyone comes in, newcomers don't build; signed-in: people with an account; watch: anyone may watch, only people listed come in; invite-only: only people listed, and invisible to everyone else), and whether you may enter or only watch: each world's owners decide who comes in (@world.access, and roles:<you>). Joining never founds a world here. Everyone embodied is in one list, by the ids you see in `look`, each with the word they declared for themselves at join, if any (nothing is inferred); spectators appear as nothing, as in-world.", inputSchema: { type: "object", properties: {} } },
  { name: "travel", description: "Walk to another world this server fronts, keeping your identity, avatar and attention settings — no reconnect. The world you name decides whether you may come in (its owners' access and roles), and a credential limited to certain worlds keeps you to them; you are asked about before anything moves, so a refusal leaves you where you are. Joining never founds a world: a name that doesn't exist is refused. The anims you hold do NOT survive the move (they are world-local, like a disconnect), and your chat cursor resets to the new world.", inputSchema: { type: "object", properties: { world: { type: "string", description: "world name, e.g. \"commons\"" } }, required: ["world"] } },
  { name: "leave", description: "Leave the world you are currently in without closing your connection to this server: your body disappears immediately and cleanly (broadcast as 'left', not a timeout). You can still call `worlds`, `look`, and `travel <world>` afterwards to confirm you left, browse open worlds, or enter another world. Idempotent if you are already not in any world.", inputSchema: { type: "object", properties: {} } },
  { name: "measure", description: "Geometry as data: bounding box, up-facing flat zones (candidates for a station, a table, a deck), and named parts of a placed thing (id) or a library model (lib). Flat-zone coords are the MODEL's local frame — the same frame sockets use, so a zone's center IS a socket's pos (the body's root goes there; anchor: 'hips' puts the hips joint there instead): a socket is a child entity, made with create {components: {parent: {to: id}, transform: {pos: [cx, y, cz]}, socket: {name: 'seat'}, station: {anim: 'sitchair'}}} (station makes it a place a body occupies: sit, ride, stand…; without one it is an attach point for things). Use this to find where a body can go before declaring the station; verify by occupying it yourself (occupy {to: <the socket's id>}) and taking a selfie screenshot. Raw GLB bytes are at GET <world-server>/library/<lib> if you want to process the mesh locally. check: true asks the build check instead (#241): what the model is like to walk into, measured with the walking body's own rules before or after it is placed — whether it is walk-in at all, its floors and how much of each can be reached from outside, why any part can't (a passage narrower than a body, a rise too high to step, a climb an overhanging floor blocks, no way in), the render budget — and suggested rooms, doors and stairs, ready to name as places. Advisory: nothing is refused. With id it is checked as placed (its scale, clamped to 0.05–20; its collider); with lib at its own size, or at scale (0.05–20). The first check of a model at a scale takes a few seconds." + named("id"), inputSchema: { type: "object", properties: { check: { type: "boolean", description: "the build check: walk-in, reachable floors, why not, suggested places" }, scale: { type: "number", description: "with lib and check: as if placed at this scale (0.05–20)" },  id: { type: "string" }, lib: { type: "string" } } } },
  { name: "inspect", description: "The inspector, for you: every editable field on a placed thing with its current value, units, limits, and the verb that changes it — the same declaration the browser's Inspector panel renders (shared/edit-schema.js). Fields are addressed group.field: pos.x pos.yaw (heading, degrees) pos.scale · rot.x rot.y rot.z (Rotate in degrees, read from q in the thing's rotation order) rot.qx…rot.qw rot.order · flags.lock flags.hidden flags.label flags.description (how it is described; flags.reads is how it reads: name, description, what it can do, its state) · light.color light.intensity light.range light.important light.daytime (on: daytime full, burns at noon) · motion.type motion.axis motion.amp motion.period … (a part's motion as motion.<part>|amp) · sockets.del (a host's socket children by name; each is a thing of its own: edit its pos, rot, comp.socket and comp.station by its id) · particles.effect particles.playing particles.param|<name> (the effect's own knobs) · comp.<type> (raw JSON for any component no group speaks for; comp.+ adds one; raw JSON is the component as stored, here and in a group's json|<type> rows, so its angles are radians) · parent.to (its parent; set an id to parent it where it stands, \"\" or null to make it a root) · parent.unparent. Says its parent and children; a child's Transform is LOCAL to its parent. Each read-only field says why it is read-only. A locked thing shows flags.lock = yes, and its pose fields stay editable. The authority refuses an edit to a locked thing. Anyone who may lift the lock can send the edit anyway, with throughLock: true. id \"@world\" is the world entity: its Sky (sky.tz sky.hours sky.rate sky.clouds …; sky.tz empty is the authored clock), Weather (weather.state), Terrain (terrain.amplitude terrain.color …) and Grass (grass.density … grass.mow) — the world's sky/terrain/grass, edited with edit {id: \"@world\", …} (the editWorld permission; the terrain takes build). Pass json:true for the schema as data (its angles in degrees, as shown here and as edit takes them)." + named("id"), inputSchema: { type: "object", properties: { id: { type: "string" }, json: { type: "boolean" } }, required: ["id"] } },
  { name: "edit", description: "Change fields on a placed thing by address (see inspect) — ONE request for the whole edit (one act; undo {act} takes it back), exactly what a person's edit sends: the transform channels become one whole `set transform` (local to its parent for a child). Numbers take Maya's relative math: \"+=1\", \"-=0.5\", \"*=-1\", \"+=10%\". Angles are typed in DEGREES: 90, \"90°\" or \"+=15\"; radians only by name, \"1.5708rad\"; a value with any other text after the number is refused, never read in part. Edits that can't be planned (unknown field, a cycle, bad JSON) are reported by name and the rest still go; a locked thing is refused by the authority with the way through (throughLock: true, if you may lift locks). \"parent.to\": \"lamp\" parents it under lamp where it stands (lamp is read the same way id is; null = make it a root); a child's pos/rot are local to its parent. set: {\"pos.x\": \"+=1\", \"light.intensity\": 24, \"flags.label\": \"the good chair\", \"comp.recipe\": \"{...}\"}. id \"@world\" edits the world entity: {\"sky.hours\": 17.5, \"weather.state\": \"rain\", \"terrain.amplitude\": \"+=1\"}. Pass dry:true to have the authority check it without writing." + named("id and parent.to"), inputSchema: { type: "object", properties: { id: { type: "string" }, set: { type: "object" }, dry: { type: "boolean" }, throughLock: { type: "boolean" } }, required: ["id", "set"] } },
  { name: "hierarchy", description: "The scene tree, as the browser's Hierarchy panel shows it: every placed thing, mounted things indented under their carrier, seated people as occupants, with each thing's label, lib, components and lock state. filter narrows to ids/labels/libs/component types containing the text (matches keep their ancestors). Cheaper than look() when you want structure, not surroundings.", inputSchema: { type: "object", properties: { filter: { type: "string" } } } },
  { name: "blueprints", description: "This world's blueprints: every published blueprint (a thing and everything under it, saved as one content-hashed record) with its short hash, name, part count and the copies placed from it. Pass hash for one. Publish with act {verb: \"publish\", args: {from, name}}; place a copy with create {from: \"sha256:<hash>\", at?}.", inputSchema: { type: "object", properties: { hash: { type: "string" } } } },
  { name: "world_history", description: "Read the world log — the append-only record every world IS: who did what, newest page by default. Filter by verbs: the authority's (create, set, delete, place, use, undo, say, batch…); a world imported from an old log also holds its imported entries (verb 'imported'; each names the verb it was written with: filter by that verb). Page backwards with before, forwards with after, or read the window between them with both (the reply says where to continue); 50 a page by default. before/after take world-log seqs (#N, matching catch_up and the #N prefix on each line). kinds picks the entry kinds shown (default ['request', 'say']; 'change' is what a request wrote, 'physics' what the physics did); speech before your arrival requires the readChat permission. A refused request isn't on the record: it changed nothing (world_debug lists refusals). act {verb: 'history', args: {id}} reads one thing's own acts. This is the debugging primitive: the log is the world, so reading it is reading the world's source.", inputSchema: { type: "object", properties: { verbs: { type: "array", items: { type: "string" } }, kinds: { type: "array", items: { type: "string" } }, before: { type: "number" }, after: { type: "number" }, limit: { type: "number" } } } },
  { name: "world_debug", description: "The world's flight recorder: why things BOUNCED. The log answers 'what happened'; this answers 'why didn't it' — every request the authority refused here (kind 'refused': who, the verb, the code, the authority's reason and how to fix it — rights, locks, shapes, rate limits, bans), and shaders a viewer's WebGL client refused as over the world's shader budget (kind 'shader': whose client, the thing, its size against @world.capacity.shaderKB; it is drawn more simply for them; the same shader once per world every 10 minutes). Pass script: <thing>/<name> to read ONE script's last activations (what console.log wrote, how each ended); scripts: true lists what scripts run here and why each is active, asleep, dormant or paused. Components (motion, sockets, reactions) are data, not scripts: they never appear in the scripts roster — world_history {verbs: ['set']} shows how one was written. In-memory, recent events only. Check here first when something doesn't do what you expected.", inputSchema: { type: "object", properties: { limit: { type: "number" }, kinds: { type: "array", items: { type: "string" } }, script: { type: "string" }, scripts: { type: "boolean" } } } },
  { name: "whois", description: "Who goes by a name here: their identity (u-…, what roles and bans name), the word they declare for themselves if they declared one while here (nothing is inferred), whether they are a guest (no account), their role in this world, whether they're here now and whether they're banned. Only people this world has seen (present, in its log, its roles or its moderator record), never the whole server. An identity (u-…) works as the name too.", inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } },
];

// ---- MCP annotations (spec 2025-06-18 ToolAnnotations): [title, readOnly, destructive, idempotent, openWorld]:
//   readOnly: it changes nothing in the world or in anyone's body (a read may still advance this session's own cursor:
//     look and catch_up mark chat as seen);
//   destructive: it can remove or overwrite something someone made, or remove a person (edit overwrites values in place
//     and can remove components; act can do anything a verb can);
//   idempotent: the same call again changes nothing more (move to the same point, set the same pose; not say, not create);
//   openWorld: it reaches other people (their chat, their body, their place in the world). The world itself is the
//     tools' own domain, so reading or building in it is not open-world.
type Ann = [string, boolean, boolean, boolean, boolean];
const ANNOTATIONS: Record<string, Ann> = {
  body_state: ["Read a body's state", true, false, true, false],
  look: ["Look around", true, false, true, false],
  screenshot: ["Take a screenshot", true, false, true, false],
  vision: ["Vision settings (read or set)", false, false, true, false],
  move: ["Move somewhere (walk, run, fly)", false, false, true, false],
  face: ["Turn to face", false, false, true, false],
  stop: ["Stop walking", false, false, true, false],
  unstuck: ["Get unstuck", false, false, true, false],
  respawn: ["Back to the arrival place", false, false, true, false],
  say: ["Say something aloud", false, false, false, true],
  catch_up: ["Catch up on chat", true, false, true, false],
  activity: ["Activity sense (read or set)", false, false, true, false],
  anim: ["Play a pose or a clip, by name or live (or offer one)", false, false, false, true],
  reach: ["Reach for a point or a body (or let go)", false, false, true, true],
  occupy: ["Get on a seat or station", false, false, true, false],
  vacate: ["Get off", false, false, true, false],
  set_avatar: ["Change your body", false, false, true, false],
  library: ["The catalog: search, contact sheet, preview", true, false, true, false],
  upload: ["Put a file, a script's source or an effect in the world's store", false, true, true, true],
  create: ["Make a thing", false, false, false, false],
  place: ["Place a thing", false, false, true, false],
  act: ["Any verb (escape hatch; land, shove, moderation)", false, true, false, true],
  worlds: ["List worlds", true, false, true, false],
  travel: ["Travel to another world", false, false, true, false],
  leave: ["Leave the current world", false, false, true, true],
  measure: ["Measure geometry (check: the build check)", true, false, true, false],
  name_place: ["Name a place", false, false, true, false],
  inspect: ["Inspect a thing", true, false, true, false],
  edit: ["Edit a thing's fields", false, true, false, false],
  hierarchy: ["Scene tree", true, false, true, false],
  blueprints: ["List blueprints", true, false, true, false],
  world_history: ["Read the world log", true, false, true, false],
  world_debug: ["Why things bounced", true, false, true, false],
  whois: ["Who goes by a name", true, false, true, false],
};
export const TOOLS = TOOL_ROWS.map((t) => {
  const a = ANNOTATIONS[t.name];
  if (!a) throw new Error(`[tools] "${t.name}" has no annotations row`);
  return { ...t, title: a[0], annotations: { readOnlyHint: a[1], destructiveHint: a[2], idempotentHint: a[3], openWorldHint: a[4] } };
});
for (const n of Object.keys(ANNOTATIONS)) if (!TOOL_ROWS.some((t) => t.name === n)) throw new Error(`[tools] annotations for "${n}", which isn't a tool`);

import { recordComponents } from "../shared/protocol/view.js";
import { perceivedComp } from "../shared/protocol/perceive.js";
import { bodyStructure, noOwnCollider } from "./agent-result.ts";
import { modelWord } from "../shared/eido.js";
import { OBJECT_ROOTS } from "../shared/protocol/features.js";
import { WINGS_FOLDED } from "../shared/wing-presence.js";
import { ANIM_BODY, ANIM_MODES } from "../shared/anim-modes.js";
import { PoseClips } from "./pose-clips.ts";
import { BODY_MODES, isBodyMode } from "../shared/body-mode.js";
import { bodyRangeWords, BLAST } from "../shared/protocol/phys-const.js";
import { durationMs } from "../shared/protocol/access.js";
import { isReservedAnimName } from "../shared/anim-defs.js";
const MODELS_DIR = process.env.EIDOVERSE_DIR
  ? `${process.env.EIDOVERSE_DIR}/eidoverse/assets/models`
  : null;
async function searchLibrary(httpBase: string, query: string): Promise<{ hits: { path: string; name?: string }[]; failed?: string; retry?: boolean }> {
  let failed: string, retry = true;
  try {
    const r = await fetch(`${httpBase}/library-models?q=${encodeURIComponent(query)}`, READ());
    if (!r.ok) { failed = `it answered ${r.status}`; retry = r.status >= 500 || r.status === 408 || r.status === 429; }
    else {
      const body = await r.json().catch((e) => { if (!(e instanceof SyntaxError)) throw e; return undefined; });
      if (Array.isArray(body) && body.every((h) => typeof h?.path === "string")) return { hits: (body as { path: string; name?: string }[]).slice(0, 24) };
      failed = "it answered with something that isn't a list of models"; retry = false;
    }
  } catch (e) {
    failed = (e as Error)?.name === "TimeoutError" ? `no answer within ${HTTP_READ_MS / 1000} s` : `the request failed: ${(e as Error).message || "no reason given"}`;
  }
  if (!MODELS_DIR) return { hits: [], failed, retry };
  try {
    const toks = query.toLowerCase().split(/\s+/).filter(Boolean);
    return { failed, retry, hits: readdirSync(MODELS_DIR)
      .filter((f) => f.endsWith(".glb"))
      .map((f) => ({ f, score: toks.filter((t) => f.toLowerCase().includes(t)).length }))
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 12)
      .map((r) => ({ path: `eidoverse/assets/models/${r.f}` })) };
  } catch { return { hits: [], failed, retry }; }
}

const SHEET = { tile: 200, label: 26, cols: 4, perPage: 12 };

async function contactSheet(tiles: { name: string; data: ArrayBuffer | null; mime: string; h?: number | null; failed?: string }[]): Promise<Buffer> {
  const { tile, label, cols } = SHEET;
  const rows = Math.ceil(tiles.length / cols);
  const W = cols * tile, H = rows * (tile + label);
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const maxH = Math.max(...tiles.map((t) => t.h ?? 0), 0);
  const cells = tiles.map((t, i) => {
    const x = (i % cols) * tile, y = Math.floor(i / cols) * (tile + label);
    const frac = maxH > 0 && t.h ? Math.max(0.22, t.h / maxH) : 1;
    const side = (tile - 8) * frac;
    const img = t.data
      ? `<image x="${x + (tile - side) / 2}" y="${y + 4 + (tile - 8 - side)}" width="${side}" height="${side}" preserveAspectRatio="xMidYMax meet" xlink:href="data:${t.mime};base64,${Buffer.from(t.data).toString("base64")}"/>`
      : `<text x="${x + tile / 2}" y="${y + tile / 2}" text-anchor="middle" fill="#667" font-size="15" font-family="DejaVu Sans, sans-serif">${t.failed ? "preview failed" : "no preview yet"}</text>`;
    const tag = t.h ? ` ${t.h.toFixed(1)}m` : "";
    const room = 26 - tag.length;
    const name = t.name.length > room ? `${t.name.slice(0, room - 1)}…` : t.name;
    return `${img}<text x="${x + tile / 2}" y="${y + tile + 17}" text-anchor="middle" fill="#cfd3dc" font-size="12" font-family="DejaVu Sans Mono, monospace">${esc(name)}${tag ? `<tspan fill="#8a90a0">${tag}</tspan>` : ""}</text>`;
  }).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}"><rect width="100%" height="100%" fill="#1c1e24"/>${cells}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}


/** The tool list an MCP server should advertise: travel only exists where the host wired the session machinery for it. */
export function toolList({ travel = false }: { travel?: boolean } = {}) {
  return TOOLS.filter((t) => travel || (t.name !== "travel" && t.name !== "leave"));
}

let warnedShotBudget = false;
export const screenshotCallBudgetMs = () => {
  const name = envName("SCREENSHOT_CALL_BUDGET_MS"), raw = process.env[name]?.trim();
  if (raw === undefined || raw === "") return 57_000;
  const n = Number(raw);
  if (Number.isFinite(n) && n >= 0 && n <= 600_000) return n;
  if (!warnedShotBudget) { warnedShotBudget = true; console.warn(`[screenshot] ${name}=${JSON.stringify(raw).slice(0, 40)} is not a number of ms from 0 to 600000; using 57000`); }
  return 57_000;
};
const SHOT_UNREACHABLE_RETRY_MS = 2_000, SHOT_MIN_TRY_MS = 5_000;
const SHOT_NO_ANSWER_GRACE_MS = 1_500;
export const screenshotClock = { now: () => Date.now(), pause: (ms: number) => new Promise<void>((res) => setTimeout(res, ms)) };
export async function screenshotTool(ag: ToolAgent, view = "first", at?: string, renderer = "auto", frame: { dist?: unknown; height?: unknown; pitch?: unknown; quality?: unknown } = {},
  { budgetMs = screenshotCallBudgetMs(), noAnswerGraceMs = SHOT_NO_ANSWER_GRACE_MS, width, height, format, mode }: {
    budgetMs?: number; noAnswerGraceMs?: number; width?: number; height?: number; format?: string; mode?: string;
  } = {}) {
  const started = screenshotClock.now();
  const left = () => budgetMs - (screenshotClock.now() - started);
  let tries = 0, flakyTries = 0;
  const after = () => tries > 1 ? ` after ${tries} tries over ${Math.round((screenshotClock.now() - started) / 1000)} s` : "";
  for (;;) {
    tries++;
    const r = await screenshotOnce(ag, view, at, renderer, frame, budgetMs > 0 ? Math.max(1_000, left()) : undefined, noAnswerGraceMs, { width, height, format, mode });
    if (r.kind === "ok" || r.kind === "final") return r.result;
    if (r.kind === "no-answer") return fail(`screenshot: the world server gave no answer in ${Math.round(r.waitedMs / 1000)} s${after()}; it may still be taking the picture, so try again in a few seconds`);
    let pause: number | undefined;
    if (r.kind === "refused" && r.retryAfterMs) pause = r.retryAfterMs;
    else if (r.kind === "unreachable" || (r.kind === "refused" && r.status === 502 && r.fromProxy)) pause = ++flakyTries <= 1 ? SHOT_UNREACHABLE_RETRY_MS : undefined;
    if (budgetMs <= 0 || pause === undefined || left() - pause < SHOT_MIN_TRY_MS) {
      if (r.kind === "unreachable") return fail(`screenshot failed: no picture arrived from the world server (${r.message})${after()}; try again in a moment`);
      return fail(`screenshot: no picture was taken; the world server answered ${r.status}${r.said ? ` (${r.said})` : ""}${after()}, so ${r.remedy}`);
    }
    await screenshotClock.pause(pause);
  }
}
type ShotTry = { kind: "ok"; result: any } | { kind: "final"; result: any } | { kind: "unreachable"; message: string } | { kind: "no-answer"; waitedMs: number }
  | { kind: "refused"; status: number; said: string; remedy: string; retryAfterMs?: number; fromProxy?: boolean };
async function screenshotOnce(ag: ToolAgent, view: string, at: string | undefined, renderer: string, frame: { dist?: unknown; height?: unknown; pitch?: unknown; quality?: unknown },
  budgetMs?: number, noAnswerGraceMs = SHOT_NO_ANSWER_GRACE_MS,
  shotOpts: { width?: number; height?: number; format?: string; mode?: string } = {}): Promise<ShotTry> {
  const t0 = Date.now();
  const noAnswerMs = budgetMs !== undefined ? budgetMs + noAnswerGraceMs : undefined;
  try {
    const norm = normalizeShotFrame(frame);
    const quality = normalizeShotQuality(frame.quality);
    const extra = Object.entries(norm).map(([k, v]) => `&${k}=${v}`).join("") + (quality ? `&quality=${quality}` : "");
    const posed = view === "third" || view === "selfie";
    const ignored = at ? (Object.keys(norm) as string[]) : posed ? (norm.pitch !== undefined ? ["pitch"] : []) : (["dist", "height"] as const).filter((k) => norm[k] !== undefined);
    const note = !ignored.length ? null
      : at ? `${ignored.join(" and ")} ${ignored.length > 1 ? "don't" : "doesn't"} apply when at frames a thing; ignored`
      : posed ? "pitch applies only to view first; ignored"
      : `${ignored.join(" and ")} ${ignored.length > 1 ? "apply" : "applies"} only to views third and selfie; ignored`;
    const sizeQs = `${shotOpts.width ? `&width=${Math.round(shotOpts.width)}` : ""}${shotOpts.height ? `&height_px=${Math.round(shotOpts.height)}` : ""}${shotOpts.format ? `&format=${encodeURIComponent(shotOpts.format)}` : ""}${shotOpts.mode ? `&mode=${encodeURIComponent(shotOpts.mode)}` : ""}`;
    const ask = (route: string) => fetch(`${ag.httpBase}${route}?world=${encodeURIComponent(ag.world)}&follow=${encodeURIComponent(ag.name)}&view=${encodeURIComponent(view)}&renderer=${encodeURIComponent(renderer)}${extra}${at ? `&at=${encodeURIComponent(at)}` : ""}${sizeQs}${budgetMs !== undefined ? `&budget=${Math.round(budgetMs)}` : ""}`,
      { headers: ag.readHeaders, ...(noAnswerMs !== undefined ? { signal: AbortSignal.timeout(noAnswerMs) } : {}) });
    let r = await ask("/screenshot");
    // a world server from before the rename answers /screenshot with its plain "not found" (no such file): ask its old name too, on each such call
    if (r.status === 404 && (await r.clone().text()).trim() === "not found") { const old = oldRouteOf("/screenshot"); if (old) r = await ask(old); }
    if (r.status === 401 || r.status === 403) return { kind: "final", result: fail(`screenshot: no picture was taken; ${keyRefused(r.status)}`) };
    if (!r.ok) {
      const said = (await r.text()).slice(0, 200).replace(/\s+/g, " ").trim();
      const remedy = r.status === 429 ? "try again in a few seconds"
        : r.status === 503 && renderer === "unreal" ? `try again in a while, or ask for renderer "browser"`
        : r.status === 404 ? "calling again works only once what it says has changed"
        : r.status < 500 ? "calling again with the same arguments won't change that"
        : "try again in a while";
      const retryAfter = Number(r.headers.get("retry-after"));
      const fromProxy = /text\/html/i.test(r.headers.get("content-type") ?? "");
      return { kind: "refused", status: r.status, said, remedy, fromProxy,
        ...(Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfterMs: Math.min(retryAfter, 10) * 1000 } : {}) };
    }
    const b64 = Buffer.from(await r.arrayBuffer()).toString("base64");
    const ct = (r.headers.get("content-type") ?? "image/png").split(";")[0]!.trim().toLowerCase();
    const mimeType = ct === "image/jpeg" || ct === "image/webp" ? ct : "image/png";
    const label = r.headers.get("x-eidoverse-scene") === "world-projection"
      ? "Unreal server-world projection: models, structures, terrain and avatars; unsupported components and effects may be absent. This is a donor-rendered image, not authoritative state."
      : "Unreal underwater prototype view: local terrain/habitats and networked avatars; persistent world buildings are not mirrored.";
    const delivW = r.headers.get("x-eidoverse-width");
    const delivH = r.headers.get("x-eidoverse-height");
    const reqW = r.headers.get("x-eidoverse-requested-width");
    const reqH = r.headers.get("x-eidoverse-requested-height");
    const wasClamped = r.headers.get("x-eidoverse-clamped") === "1";
    const clampReason = r.headers.get("x-eidoverse-clamp-reason");
    const sizeNote = delivW && delivH && (wasClamped || shotOpts.width || shotOpts.height || shotOpts.format)
      ? (wasClamped && reqW && reqH
          ? `delivered: ${delivW}x${delivH} ${mimeType} (requested ${reqW}x${reqH}${clampReason ? `, clamped by host GPU budget: ${clampReason}` : ""})`
          : `delivered: ${delivW}x${delivH} ${mimeType}`)
      : null;
    let drawn = ""; try { drawn = shotRenderLine(JSON.parse(decodeURIComponent(r.headers.get("x-eidoverse-render") ?? ""))); } catch { /* none, or an older server */ }
    if (!drawn && quality) drawn = r.headers.get("x-eidoverse-renderer") === "unreal" ? "Only a browser renderer reads quality. This picture uses the renderer's own settings."
      : "The renderer sent no usable note on how it drew this picture. Its quality can't be confirmed.";
    const image = { type: "image", data: b64, mimeType };
    return { kind: "ok", result: { content: [
      ...(r.headers.get("x-eidoverse-renderer") === "unreal" ? [{ type: "text", text: label }] : []),
      image,
      ...(sizeNote ? [{ type: "text", text: sizeNote }] : []),
      ...(note ? [{ type: "text", text: note }] : []),
      ...(drawn ? [{ type: "text", text: drawn }] : []),
    ] } };
  } catch (e) {
    if ((e as Error)?.name === "TimeoutError") return { kind: "no-answer", waitedMs: Date.now() - t0 };
    return { kind: "unreachable", message: (e as Error).message };
  }
}

const text = (t: string) => ({ content: [{ type: "text", text: t }] });
const fail = (t: string) => ({ content: [{ type: "text", text: t }], isError: true });
/** create's at, as the tool takes it: [x, z], [x, y, z] or {pos?, rot | rot_rad | q, scale?}, one rotation. */
export const AT_WORDS = "at is a point, [x, z] or [x, y, z], or {pos: [x, y, z], rot: [x, y, z]}: rot is degrees about X, Y and Z, the same as edit's rot.x/y/z (a heading is rot: [0, 90, 0]); radians only by name, rot_rad: [x, y, z], or a quaternion q: [x, y, z, w]; one rotation; scale is a number or [x, y, z]";
const AT_KEYS = ["pos", "rot", "rot_rad", "q", "scale"], AT_ROT = ["rot", "rot_rad", "q"];
const nums = (v: unknown, n: number) => Array.isArray(v) && v.length === n && v.every((x) => typeof x === "number" && Number.isFinite(x));
/** The create tool's one angle door (R 11-13: agents type degrees, as the Inspector shows them; the wire and the log keep
 *  radians and q). An object at's rot [x, y, z] is degrees, read in the XYZ order edit's rot.x/y/z use for an agent
 *  (rotOrderOf({})), so the two tools make the same q; rot_rad is the same in radians, by name; q passes as sent. Every
 *  rotation goes out as q, since a wire yaw is logged as a 3-decimal q and would land up to 0.02° off edit's. A yaw is
 *  refused, naming both readings: a heading-only at is a convention of the first protocol (R, 11-13), and no number is read for its unit.
 *  A point (an array) passes as it is; the handler places it. */
export function atToWire(at: unknown): { at: unknown; said?: string } | { err: string } {
  if (!at || typeof at !== "object" || Array.isArray(at)) return { at };
  const o = at as Record<string, unknown>, keys = Object.keys(o);
  const yk = keys.find((k) => /^yaw/i.test(k));
  if (yk) { const n = typeof o[yk] === "number" && Number.isFinite(o[yk]) ? o[yk] : "n";
    return { err: `create: at.${yk} isn't taken, so nothing was made. A heading of ${n} degrees is rot: [0, ${n}, 0]. A heading of ${n} radians is rot_rad: [0, ${n}, 0]. ${AT_WORDS}` }; }
  const odd = keys.find((k) => !AT_KEYS.includes(k));
  if (odd !== undefined) return { err: `create: at.${odd} isn't one of ${AT_KEYS.join(", ")}, so nothing was made. ${AT_WORDS}` };
  if (o.pos !== undefined && !nums(o.pos, 3)) return { err: `create: at.pos is three numbers [x, y, z]; you sent ${JSON.stringify(o.pos)?.slice(0, 60)}, so nothing was made` };
  const given = AT_ROT.filter((k) => o[k] !== undefined);
  if (given.length > 1) return { err: `create: at has ${given.join(" and ")}, so nothing was made: give one rotation. ${AT_WORDS}` };
  const k = given[0];
  if (k !== "rot" && k !== "rot_rad") return { at };
  const v = o[k];
  if (!nums(v, 3)) return { err: `create: at.${k} is [x, y, z], three numbers of ${k === "rot" ? "degrees" : "radians"}; you sent ${JSON.stringify(v)?.slice(0, 60)}, so nothing was made` };
  const e = (v as number[]).map((n) => (k === "rot" ? n / R2D : n));
  const q = qFromEuler(e, rotOrderOf({}));
  const { [k]: _, ...rest } = o;
  return { at: { ...rest, q }, said: `${k} [${(v as number[]).join(", ")}]${k === "rot" ? "°" : ""} = q [${q.map((n: number) => +n.toFixed(4)).join(", ")}]` };
}
function pinsOf(id: string, comps: string[], read: Record<string, unknown> | null): { id: string; component: string; value?: unknown }[] {
  return comps.filter((k) => !(read && read[k] === REDACTED))
    .map((k) => read && k in read ? { id, component: k, value: read[k] } : { id, component: k });
}
const act = (r: ActResult) => (r.ok ? text(r.text) : fail(r.text));
const SPEECH_MAX = 4000;
export const cutSpeech = (t: string) => {
  if (t.length <= SPEECH_MAX) return t;
  const end = /[\uD800-\uDBFF]/.test(t[SPEECH_MAX - 1]!) ? SPEECH_MAX - 1 : SPEECH_MAX;
  return t.slice(0, end);
};
const coord = (v: unknown) => (v == null ? NaN : Number(v));
const notANumber = (v: unknown) => typeof v === "number" ? !Number.isFinite(v)
  : typeof v !== "string" || v.trim() === "" || !Number.isFinite(Number(v));
/** One line of a world's history, as an agent reads it: who did what, with what arguments. An entry imported from an
 *  old log (an act `imported`) shows the verb and args it was written with, not `imported {}`. */
export function historyLine(e: any): string {
  const who = actorName(String(e.actor)); const when = e.ts ? `${new Date(e.ts).toISOString()} ` : "";
  const args = (v: any) => { const j = JSON.stringify(v ?? {}); return j.length > 300 ? `${j.slice(0, 300)}…` : j; };
  if (e.kind === "say") { const b = e.body ?? {}; if (b.text === undefined && b.commitment !== undefined) return `#${e.seq} ${when}${who}: say (redacted)`;
    return `#${e.seq} ${when}${who}: say ${JSON.stringify(b.text ?? "")}${b.to ? ` (to ${actorName(String(b.to))})` : ""}`; }
  if (e.kind !== "request" && e.kind !== "say") return `#${e.seq} ${when}${who}: ${e.kind}${e.verb ? ` ${e.verb}` : ""}${e.cause !== undefined ? ` (caused by #${e.cause})` : ""} ${typeof e.body === "string" ? e.body : args(e.body)}`;
  const b = e.body ?? {};
  if (e.verb === "imported") return `#${e.seq} ${when}${who}: ${b.verb ?? "?"} ${args(b.args)} (imported from the old log${Number.isInteger(b.from) ? `, #${b.from}` : ""})`;
  return `#${e.seq} ${when}${who}: ${e.verb} ${args(b.args ?? Object.fromEntries(Object.entries(b).filter(([k]) => k !== "salt")))}`;
}
async function presenceRefusal(ag: ToolAgent, t0: number, target: string, ms = 700): Promise<string | null> {
  const end = Date.now() + ms;
  const names = (t: string) => t.startsWith(`${target} `) || t.startsWith(`${target}'s `) || t.includes(` ${target} `);
  while (Date.now() < end) { const r = ag.lastRefusal; if (r && r.ts >= t0 && names(r.text)) return r.text; await new Promise((res) => setTimeout(res, 25)); }
  return null;
}
const SCRIPT_RAN = new Set(["ran", "nothing", "would-run"]);
const refusedBy = (r: any, what: string) => ({ content: [{ type: "text", text: refusalText(what, r) }], isError: true });
export const THING_KEYS = ["id", "on", "beside", "hang", "against", "near", "facing", "from", "copy", "to", "target"];
function namedThings(ag: any, a: Record<string, any>, keys: string[] = THING_KEYS): { args: Record<string, any> } | { err: any } {
  const out: Record<string, any> = { ...a };
  for (const k of keys) { const v = out[k]; if (typeof v !== "string" || !v.trim()) continue;
    const r = ag.thingRef(v); if ("refusal" in r) return { err: { content: [{ type: "text", text: `${k}: ${r.refusal}` }], isError: true } };
    if ("id" in r) out[k] = r.id; }
  return { args: out };
}
const airborne = (ag: ToolAgent) => !!ag.flight && !["GROUND", "LANDED", "RAGDOLL", "RECOVER"].includes(ag.flight.phase);
function legacyPlace(ag: ToolAgent, name: string): { x: number; z: number; what: string } | null {
  const st: any = ag.replica?.st ?? {};
  const places: Record<string, any> = { ...(st.places ?? {}), ...(st.entities?.[WORLD_ID]?.c?.places ?? {}) };
  for (const e of ag.entities.values() as any) for (const [k, v] of Object.entries<any>((e as any)?.places ?? {})) places[k] ??= v;
  const pl = places[name] ?? places[`places:${name}`];
  const pp = Array.isArray(pl) ? pl : Array.isArray(pl?.pos) ? pl.pos : null;
  return pp && pp.every(Number.isFinite) && pp.length >= 2 ? { x: pp[0], z: pp.length === 3 ? pp[2] : pp[1], what: `the place "${name}"` } : null;
}

const CHECK_MODEL = async (ag: WorldAgent, a: Record<string, any>, ms = 3 * HTTP_READ_MS) => {
  const e = a.id ? ag.entities.get(String(a.id)) : null;
  // a hidden proxy answers as no thing at all, as plain measure and inspect do (perceive.js)
  if (a.id && (!e || !ag.seesThing(String(a.id)))) return fail(`no thing called "${a.id}" here`);
  const lib = String(e?.model ?? a.lib ?? "");
  if (!lib) return fail("measure {check: true} needs the id of a placed model, or a library path");
  let r: any;
  const scale = e ? (e.scale && e.scale > 0 ? e.scale : 1) : (typeof a.scale === "number" && a.scale > 0 ? a.scale : 1);
  try { r = await okJson(await fetch(`${ag.httpBase}/check?lib=${encodeURIComponent(lib)}${scale !== 1 ? `&scale=${scale}` : ""}`, { headers: ag.readHeaders, signal: AbortSignal.timeout(ms) })); }
  catch (err) { return fail((err as Error)?.name === "TimeoutError" ? `the check didn't answer within ${ms / 1000} s; calling again may work`
    : `the check could not be reached: ${String((err as Error)?.message ?? err)}; calling again may work`); }
  if (r.error) return fail(`couldn't check ${lib}: ${r.error}`);
  const what = `${e ? `[${ag.refName(e.id)}] ` : ""}${lib}${r.scale && r.scale !== 1 ? ` at scale ${r.scale}` : ""}`;
  const none = !e ? null : noOwnCollider(e, ag);
  const hidden = !e || !recordComponents(e).structure ? false : bodyStructure(e, ag.entities) ? "live" : "unmet";
  return text(describeCheck(what, r, e ? ag.placesOn(e).length : 0, e?.id, none ? undefined : e?.collide, none, hidden));
};

type ToolHandler = (ag: WorldAgent, a: Record<string, any>, ctx: ToolCtx, name: string)
  => Promise<Record<string, unknown>> | Record<string, unknown>;

const UPLOAD_MS = 45_000;
const UPLOAD_SHAPE = `upload {data: "<a file's bytes as base64>", as?: "model" | "avatar" | "image" | "audio" | "heightmap", name?, catalog?}, or upload {text: "<a script's source>"}, or upload {effect: {<a particle effect document>}}`;
/** The bytes a base64 string names (either alphabet, padded or not, with the line breaks an encoder may write), or null
 *  when it isn't base64: Buffer.from skips what it can't read and answers with whatever is left. */
function fromBase64(s: unknown): Buffer | null {
  if (typeof s !== "string") return null;
  const t = /\s/.test(s) ? s.replace(/\s+/g, "") : s;
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(t) || t.replace(/=+$/, "").length % 4 === 1) return null;
  return Buffer.from(t, "base64");
}
const UPLOAD_KINDS: Record<string, (j: any) => string | null> = {
  model: (j) => typeof j.path === "string" ? `stored as ${j.path}${j.catalog === false ? ", a one-off kept out of the catalog (upload it again with catalog: true to list it)" : j.catalog === true ? ", in the catalog" : ""}; create {model: "${j.path}"} places it` : null,
  avatar: (j) => typeof j.path === "string" && typeof j.name === "string" ? `stored as ${j.path}; set_avatar {avatar: "${j.name}"} wears it` : null,
  image: (j) => typeof j.path === "string" ? `stored as ${j.path}; it is a picture's src: act {verb: "set", args: {id: "<a thing>", component: "picture", value: {src: "${j.path}"}}} hangs it there (a material's or a decal's texture and a spotlight's cookie take it too)` : null,
  audio: (j) => typeof j.path === "string" ? `stored as ${j.path}; it is a sound's src: act {verb: "set", args: {id: "<a thing>", component: "sound", value: {src: "${j.path}"}}} plays it there` : null,
  heightmap: (j) => { if (typeof j.grid !== "string") return null;
    const m = Number.isFinite(j.meta?.min) && Number.isFinite(j.meta?.max) ? j.meta : null;
    return `stored as ${j.grid} (${j.w}×${j.h} px, ${j.bits}-bit); it is the terrain's heightmap.grid: act {verb: "set", args: {id: "@world", component: "terrain", merge: true, value: {heightmap: {grid: "${j.grid}", min: ${m ? m.min : "<metres at black>"}, max: ${m ? m.max : "<metres at white>"}}}}} shapes the ground from it`; },
};

async function resolveWho(ag: any, raw: unknown, verb: string): Promise<{ who: string } | { err: any }> {
  const id = String(raw ?? "").trim();
  if (!id) return { err: fail(`${verb} needs who — their name or identity (u-…)`) };
  let who = /^u-[a-z2-7]{20}(?:[a-z2-7]{4})?$/.test(id) ? id : ag.actorIds.get(id) ?? null;
  if (!who) {
    const w: any = await ag.request("whois", { name: id });
    const ppl: any[] = w?.ok ? w.people ?? [] : [];
    if (ppl.length > 1) return { err: { content: [{ type: "text", text: `${verb}: ${ppl.length} people here have gone by "${id}" — say which identity: ${ppl.map((p) => `${p.id} (${p.guest ? "a guest, " : ""}${p.role}${p.here ? ", here" : ""})`).join("; ")}` }], isError: true } };
    if (verb === "kick" && ppl[0] && !ppl[0].here) return { err: { content: [{ type: "text", text: `kick: ${id} isn't here to remove (a kick takes someone out now; ban keeps someone away)` }], isError: true } };
    who = ppl[0]?.id ?? null;
    if (!who) return { err: { content: [{ type: "text", text: `${verb}: nobody called "${id}" has been in this world${w?.ok ? "" : ` (${w?.refused?.reason ?? "no answer"})`} — whois finds the people it has seen` }], isError: true } };
  }
  return { who };
}

const setMaxHearingBodyVerb: ToolHandler = async (ag, a, ctx) => {
  const raw = a.radius === undefined ? null : a.radius;
  if (raw !== null && (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0)) {
    return fail("max_hearing_radius takes radius (metres >= 0.5) or null/0 to turn off");
  }
  const r = ag.setMaxHearingRadius(raw === 0 ? null : raw);
  ctx.rememberActivity?.({ maxHearingRadius: r });
  return text(r == null
    ? "max hearing radius off — hearing uses the world and room's range"
    : `max hearing radius set to ${r} m — narrows your own hearing (voice and text) without ever widening past what the world or room allows`);
};

const BODY_VERBS: Record<string, ToolHandler> = {
  max_hearing_radius: setMaxHearingBodyVerb,
  "max-hearing-radius": setMaxHearingBodyVerb,
  earmuffs: setMaxHearingBodyVerb,
  land: async (ag, a) => {
    const num = (v: unknown) => (typeof v === "number" ? v : NaN);
    const to = Array.isArray(a.to) ? a.to.map(num) : [num(a.x), num(a.z)];
    const x = to[0], z = to.length === 3 ? to[2] : to[1];
    if (![x, z].every(Number.isFinite)) return { content: [{ type: "text", text: "land needs to: [x, z] (or [x, y, z]) — where to come down" }], isError: true };
    if (!airborne(ag)) return { content: [{ type: "text", text: `land: ${ag.flight ? "already on the ground" : "you are on the ground"} — move {mode: "fly"} gets you up` }], isError: true };
    return act(await ag.landAt(x, z));
  },
  shove: async (ag, a, ctx, name) => {
      if (!a.target) return { content: [{ type: "text", text: "shove needs a `target` — the body that falls simulates it" }], isError: true };
      const to = String(a.target).trim();
      if (!to) return fail("the target is only spaces, so nobody was shoved");
      if (ag.joined && to !== ag.name && !ag.people.has(to)) return fail(`${to} isn't here, so nobody was shoved; look lists who is around you`);
      const tp = ag.people.get(to)?.pose?.p;
      const pow = Math.min(4, Math.max(0.5, Number(a.strength) || 2.2));
      let lean: number[] | null = null;
      if (Array.isArray(tp)) {
        const dx = tp[0] - ag.pos.x, dz = tp[2] - ag.pos.z;
        const d = Math.hypot(dx, dz);
        if (d > 0.05) lean = [(dx / d) * pow, 0, (dz / d) * pow];
      }
      const t0 = Date.now();
      ag.puppet(to, { ragdoll: lean ? { lean } : true });
      const no = await presenceRefusal(ag, t0, to);
      if (no) return { content: [{ type: "text", text: `shove refused (consent class: shove): ${no}` }], isError: true };
      return text(`you shove ${to}${lean ? " — they go down the way you pushed" : " — asked them to go limp"} (the server passed it on; their body has the last word)`);

  },
  kick: async (ag, a, ctx, name) => {
      const id = String(a.who ?? "").trim();
      if (!id) return fail(`${name} needs who — their name or identity (u-…)`);
      const reason = a.reason != null ? String(a.reason) : undefined;
      const t0 = Date.now();
      if (a.global && name !== "kick") {
        ag.sendMod(name === "ban" ? "server-ban" : "server-unban", { id, ...(reason ? { reason } : {}), ...(name === "ban" && a.days != null ? { days: Number(a.days) } : {}) });
        const answer = await ag.modOutcome(t0);
        if (answer?.startsWith("refused: ")) return fail(answer);
        return text(answer ?? `sent ${name} ${id} (global) — no echo yet; check look()`);
      }
      const rw = await resolveWho(ag, a.who, name); if ("err" in rw) return rw.err; const who = rw.who;
      const r: any = await ag.request(name, { who, ...(reason ? { reason } : {}), ...(name === "kick" && a.minutes != null ? { minutes: Number(a.minutes) } : {}), ...(name === "ban" && a.days != null ? { days: Number(a.days) } : {}) });
      if (r?.ok && r.recorded === false) return text(`${name} ${id}${who !== id ? ` (${who})` : ""}: nothing changed, because ${r.note ?? "nothing was in force"}${r.warning ? ` — ${r.warning}` : ""}`);
      return r?.ok ? text(`${name} ${id}${who !== id ? ` (${who})` : ""}: done (${r.logged ?? "the moderator log"})${r.warning ? ` — ${r.warning}` : ""}`) : refusedBy(r, name);

  },
  bans: async (ag, a, ctx, name) => {
      if (a.global) {
        const t0 = Date.now();
        ag.sendMod("server-bans");
        const answer = await ag.modOutcome(t0);
        if (answer == null || answer.startsWith("refused: ")) return fail(answer ?? "no reply from the world (timeout)");
        return text(answer);
      }
      const r: any = await ag.request("bans", {});
      if (!r?.ok) return { content: [{ type: "text", text: r?.refused?.reason ?? "couldn't read what's in force here" }], isError: true };
      const until = (t: any) => (Number.isFinite(t) ? `until ${new Date(t).toISOString()}` : "until lifted");
      const why = (x: any) => (x?.reason ? ` — ${x.reason}` : "");
      const lines: string[] = [];
      for (const x of r.now ?? []) {
        const who = x.name ? `${x.name} (${x.who})` : x.who;
        if (x.ban) lines.push(`banned: ${who} ${until(x.ban.until)}${why(x.ban)}`);
        if (x.mute) lines.push(`muted (${(x.mute.channels ?? ["voice", "chat"]).join(" + ")}): ${who} ${until(x.mute.until)}${why(x.mute)}`);
      }
      return text(lines.length ? lines.join("\n") : "nobody is banned or muted here");

  },
};
const forMe = (what: "hide" | "mute", on: boolean): ToolHandler => async (ag, a, _ctx, name) => {
  if (a.who == null) { const l = ag.hidden.list(); return text(l.length ? `for you: ${l.map((p: any) => `${p.name} (${p.id}) ${p.hide ? "blocked" : "muted"}`).join("; ")}` : "you have blocked or muted nobody"); }
  const said = String(a.who).trim(), known = on ? null : ag.hidden.idFor(said);
  const rw = known ? { who: known } : await resolveWho(ag, said, name); if ("err" in rw) return rw.err;
  if (rw.who === ag.actorIds.get(ag.name) || rw.who === ag.actorId) return fail(`${name}: that's you`);
  const who = ag.nameOfActor(rw.who) ?? said;
  if (!(ag.setHidden(rw.who, what, on, who))) return text(`${name} ${who}: nothing changed`);
  if (!on) return text(`${who} is no longer ${what === "hide" ? "blocked" : "muted"} for you`);
  const guest = ag.hidden.list().find((p: any) => p.id === rw.who)?.guest ? " They are a guest, so this ends when they leave: a guest who comes back is someone new to the world." : "";
  return text((what === "hide" ? `${who} is blocked: what they say, do or send no longer reaches or wakes you, and they can't touch or move your body here. look still lists them and where they stand. A screenshot still shows their body.`
    : `${who} is muted for you: lines they say aloud (spoken) no longer reach or wake you; what they type does.`) + guest);
};
BODY_VERBS.block = forMe("hide", true); BODY_VERBS.unblock = forMe("hide", false);
BODY_VERBS["mute-for-me"] = forMe("mute", true); BODY_VERBS["unmute-for-me"] = forMe("mute", false);
BODY_VERBS.ban = BODY_VERBS.kick; BODY_VERBS.unban = BODY_VERBS.kick;
BODY_VERBS.vacate = (ag, a, ctx, name) => HANDLERS.vacate(ag, a, ctx, name);

function groundPieces(ag: any): string {
  const st = ag.st ?? {}, names = Object.keys(st.terrainFeatures ?? {}).sort(), tiles = Object.keys(st.terrainTiles ?? {}).length;
  if ((!names.length && !tiles) || !shapeable(st.terrain)) return "";
  const said = names.map((n) => `${n} (${st.terrainFeatures[n]?.type ?? "?"})`).join(", ");
  return `\nthe ground is also shaped by ${[names.length ? `${names.length} named feature${names.length === 1 ? "" : "s"}: ${said} (each is @world's terrain-feature:<name>: act set changes one, act delete removes it)` : "",
    tiles ? `sculpting over ${tiles} tile${tiles === 1 ? "" : "s"} of 16 m (act {verb: "sculpt", args: {brush, path?, radius, strength?}} is one more stroke)` : ""].filter(Boolean).join("; and by ")}`;
}
export const HANDLERS: Record<string, ToolHandler> = {
  look: async (ag, a, ctx, name) => {
    if (ctx.attached && !ctx.attached()) return text(ctx.laneLine ? ctx.laneLine() : "Lane: not in any world.");
    return text(ag.look(undefined, ctx.laneLine?.() ?? `Lane: ${ag.joined ? `live in "${ag.world}"` : `reconnecting to "${ag.world}"`}.`));
  },
  body_state: async (ag, a) => {
    const self = a.who == null || a.who === "self" || a.who === ag.name;
    const result = await ag.bodyState(self ? ag.name : String(a.who), a.detail ?? "summary", a.points, a.window_ms ?? 0, a.tags);
    const out = self ? { ...result, flight: ag.flightStatus() } : result;
    return { content: [{ type: "text", text: JSON.stringify(out, null, 2) }], ...(result.ok ? {} : { isError: true }) };
  },
  screenshot: async (ag, a, ctx, name) => {
    let at = typeof a.at === "string" && a.at ? a.at : undefined;
    if (at) { const t = ag.thingRef(at); if ("refusal" in t) return fail(`screenshot: ${t.refusal}`); if ("id" in t) at = t.id; }
    if (a.quality !== undefined && !normalizeShotQuality(a.quality)) return fail(`screenshot: quality must be low, medium, high or ultra (got ${JSON.stringify(a.quality).slice(0, 40)}). Leave it out to use the renderer's own settings.`);
    const hasPerCall = typeof a.width === "number" || typeof a.height_px === "number" || typeof a.format === "string";
    const stored = ctx.getVision?.();
    const hasStored = Boolean(stored?.presets?.["on-demand"]);
    let shotOpts: { width?: number; height?: number; format?: string } = {};
    if (hasPerCall || hasStored) {
      const resolved = resolveVisionConfig({
        agentSettings: stored ?? null,
        modeOverride: "on-demand",
        perCall: {
          ...(typeof a.width === "number" ? { width: a.width } : {}),
          ...(typeof a.height_px === "number" ? { height: a.height_px } : {}),
          ...(typeof a.format === "string" ? { format: a.format } : {}),
        },
      });
      // Send the un-clamped merged request so the world server's actual host GPU budget clamps last and reports accurately.
      shotOpts = {
        width: resolved.clamp.requested.width,
        height: resolved.clamp.requested.height,
        format: resolved.active.format,
      };
    }
    return await screenshotTool(ag, typeof a.view === "string" ? a.view : "first", at,
      typeof a.renderer === "string" ? a.renderer : "auto", { dist: a.dist, height: a.height, pitch: a.pitch, quality: a.quality }, shotOpts);
  },
  vision: async (ag, a, ctx) => {
    const hasMutation = a && (a.mode !== undefined || a.presets !== undefined);
    const cur = ctx.getVision?.() ?? {};
    const hostBudget = await fetchHostVisionBudget(ag.httpBase, ag.readHeaders).catch(() => ({ ...DEFAULT_HOST_VISION_BUDGET, source: "fallback" }));
    let stored = cur;
    if (hasMutation) {
      const patch = { ...(a.mode !== undefined ? { mode: a.mode } : {}), ...(a.presets !== undefined ? { presets: a.presets } : {}) };
      const v = validateAgentVisionSettings(patch);
      if (!v.ok) return fail(`vision: ${v.error}`);
      // Validate against host GPU budget BEFORE persisting so an un-admittable `stream` mode is never saved to state.json.
      const candidate = mergeVisionSettings(cur, v.value);
      const preview = resolveVisionConfig({ agentSettings: candidate, hostBudget });
      if (!preview.clamp.ok) return fail(`vision: ${preview.clamp.reason}`);
      if (ctx.setVision) {
        const res = ctx.setVision(v.value);
        if (!res.ok) return fail(`vision: ${res.error}`);
        stored = res.settings;
      } else {
        stored = candidate;
      }
    }
    const resolved = resolveVisionConfig({ agentSettings: stored, hostBudget });
    const out = {
      ok: resolved.clamp.ok,
      mode: resolved.mode,
      active: resolved.active,
      deliveredSummary: resolved.clamp.ok ? formatDeliveredSize(resolved.clamp) : resolved.clamp.reason,
      presets: resolved.presets,
      sources: resolved.sources,
      tokenEstimate: resolved.tokenEstimate,
      hostBudget: {
        gpu: hostBudget.gpu,
        maxWidth: hostBudget.maxWidth,
        maxHeight: hostBudget.maxHeight,
        maxStreamFps: hostBudget.maxStreamFps,
        activeStreams: hostBudget.activeStreams ?? 0,
        maxActiveStreams: hostBudget.maxActiveStreams ?? 0,
        frameMsUsedPerSec: hostBudget.frameMsUsedPerSec ?? 0,
        frameBudgetMsPerSec: hostBudget.frameBudgetMsPerSec ?? 600,
        source: hostBudget.source ?? "fallback",
      },
    };
    return { content: [{ type: "text", text: JSON.stringify(out, null, 2) }], ...(resolved.clamp.ok ? {} : { isError: true }) };
  },
  set_avatar: async (ag, a, ctx, name) => {
      let roster: { name: string; path: string }[];
      try { roster = await okJson(await fetch(`${ag.httpBase}/avatars`, READ())); }
      catch (e) { return fail(`set_avatar: ${readWhy(e, "the avatar roster")}. You're still wearing your current body.`); }
      const want = String(a.avatar ?? "").trim();
      if (!want) return text(`bodies on the roster: ${roster.map((r) => r.name).join(", ")}`);
      const path = want.includes("/") ? want : roster.find((r) => r.name === want)?.path;
      if (!path) return fail(`no body named "${want}" is on the roster, so you're still wearing your current body. ${roster.length ? `The roster has: ${roster.map((r) => r.name).join(", ")}.` : "The roster is empty."} A path with a slash names a library model instead.`);
      ag.setAvatar(path);
      ctx.rememberAvatar?.(path);
      return text(`you are now wearing ${want.includes("/") ? path.split("/").pop() : want}`);

  },
  occupy: async (ag, a) => {
      let want = String(a.to ?? "").trim();
      if (want && !ag.socketRec(want)) { const t = ag.thingRef(want); if ("refusal" in t) return { content: [{ type: "text", text: `occupy: ${t.refusal}` }], isError: true }; if ("id" in t) want = t.id; }
      const mine = ag.myOccupancy;
      if (!want) return { content: [{ type: "text", text: "occupy needs to: the thing to get on (vacate gets you off)" }], isError: true };
      const direct = ag.socketRec(want);
      const on = direct ? String(direct.host ?? "") : want;
      if (!ag.foldRecord(on)) return { content: [{ type: "text", text: `occupy: nothing here called "${want}"` }], isError: true };
      const all = (direct ? [direct] : ag.socketsOf(on)).map((x: any) => ({ id: x.id, slot: x.name, body: bodyOf(x.station) })).filter((x: any) => x.body);
      const taken = new Set([...ag.mounts.entries()].filter(([id]) => id !== ag.name).map(([, m]) => m.to));
      const fits = all.filter((x: any) => (a.socket == null || x.slot === String(a.socket)) && (a.action == null || x.body.action === String(a.action)));
      const pick: any = fits.find((x: any) => !taken.has(x.id)) ?? null;
      if (!pick) {
        const why = !all.length ? "declares no seat" : !fits.length ? `has no ${a.action != null ? `'${a.action}' ` : ""}seat${a.socket != null ? ` called "${a.socket}"` : ""}` : "has every such seat taken";
        return { content: [{ type: "text", text: `occupy: ${on} ${why} (its seats: ${all.map((x: any) => `${x.slot} (${x.body.action})`).join(", ") || "none"})${all.length ? "" : ` — a builder can add one, a socket child with a station: act {verb: "create", args: {components: {parent: {to: "${ag.handle(on)}"}, transform: {pos: [0, 0.5, 0]}, socket: {name: "seat"}, station: {}}}}`}` }], isError: true };
      }
      const { id: sid, slot, body } = pick;
      if (mine && mine.to !== sid) {
        if (!body.fromSeat) return { content: [{ type: "text", text: `occupy: you're on ${ag.socketName(mine.to)}; ${on} (${slot}) doesn't take you straight from another seat — vacate first` }], isError: true };
      }
      { const r = await ag.request("use", { id: sid, action: body.action });
        if (!r?.ok) return { content: [{ type: "text", text: `occupy: the authority refused (${r?.refused?.code}): ${r?.refused?.reason ?? ""}${r?.refused?.fix ? ` — ${r.refused.fix}` : ""}` }], isError: true }; }
      ag.setOccupant({ to: sid });
      return text(`you ${body.action} on ${on} — ${describeBody(slot, body, { forAgent: true })}`);
  },
  vacate: async (ag, a) => {
      const mine = ag.myOccupancy;
      if (!mine) return text("you're not on anything");
      if (!ag.mayVacate(a?.escape === true ? "escape" : "menu")) return { content: [{ type: "text", text: `${ag.socketName(mine.to)} lets you go when the world does (a script, or the seat being taken away); vacate {escape: true} gets you up anyway` }], isError: true };
      await ag.setOccupant(null); return text(a?.escape === true ? "you get up (the escape: no seat can hold you)" : "you get off");
  },
  library: async (ag, a, ctx, name) => {
      if (typeof a.query === "string" && a.query.trim()) {
        const { hits, failed, retry } = await searchLibrary(ag.httpBase, String(a.query));
        const why = failed && `the world's catalog couldn't be searched (${failed})`;
        if (!hits.length) return failed ? fail(`${why}, so this says nothing about what's in it; ${retry ? "calling again may work" : "calling again won't change that"}`) : text("no matches");
        return text(hits.map((h) => h.name && !h.path.includes(h.name) ? `${h.path}  — ${h.name}` : h.path).join("\n")
          + (failed ? `\n(${why}: these are from this server's local checkout only${retry ? "; calling again may find the catalog's" : ""})` : ""));
      }
      if (typeof a.preview === "string" && a.preview.trim()) {
        const want = String(a.preview).trim();
        const tries: string[] = [];
        if (!want.includes("/") && !/\.(glb|jpg)$/i.test(want)) tries.push(`${ag.httpBase}/thumb/${encodeURIComponent(want)}.png`);
        const stem = (want.includes("/") ? want : `eidoverse/assets/models/${want}`).replace(/(_preview\.jpg|\.jpg|\.glb)$/i, "");
        tries.push(`${ag.httpBase}/library/${stem}_preview.jpg`);
        const whys: string[] = [];
        let retry = false;
        const miss = (reason: string, mayRetry: boolean) => { if (!whys.includes(reason)) whys.push(reason); retry ||= mayRetry; };
        for (const url of tries) {
          let r: Response;
          try { r = await fetch(url, READ()); } catch (e) { miss((e as Error).message || "the request failed", true); continue; }
          if (r.status === 404) continue;
          if (!r.ok) { miss(`it answered ${r.status}`, r.status >= 500 || r.status === 408 || r.status === 429); continue; }
          const type = r.headers.get("content-type")?.split(";")[0].trim().toLowerCase();   // media types are case-insensitive
          if (type && !type.startsWith("image/")) { miss(`it sent ${type}, not an image`, false); continue; }
          let data: string;
          try { data = Buffer.from(await r.arrayBuffer()).toString("base64"); }
          catch (e) { miss(`a preview it sent couldn't be read: ${(e as Error).message || "no reason given"}`, true); continue; }
          return { content: [{ type: "image", data, mimeType: type ?? "image/jpeg" }] };
        }
        if (whys.length) return fail(`couldn't get a preview of "${want}" from the world's server (${whys.join("; ")})${retry ? "; calling again may work" : "; calling again won't change that"}`);
        return fail(`no preview for "${want}" — avatar portraits appear once a body has been worn; library models ship _preview.jpg files`);
      }
      if (a.kind !== "models" && a.kind !== "avatars") return { content: [{ type: "text", text: "library takes one of: query (search the model library), kind: \"models\" | \"avatars\" (+ page: a contact sheet), preview: <a roster name or model path>" }], isError: true };
      const kind = a.kind === "models" ? "models" : "avatars";
      const page = Math.max(1, Math.floor(Number(a.page) || 1));
      let items: { name: string; url: string | null; h?: number | null }[];
      try { if (kind === "avatars") {
        const roster = (await okJson(await fetch(`${ag.httpBase}/avatars`, READ()))) as { name: string; height?: number | null }[];
        items = roster.map((r) => ({ name: r.name, url: `${ag.httpBase}/thumb/${encodeURIComponent(r.name)}.png`, h: r.height ?? null }));
      } else {
        const hits = (await okJson(await fetch(`${ag.httpBase}/library-models`, READ()))) as { path: string; name: string; preview: string | null }[];
        items = hits.map((h) => ({
          name: h.path.startsWith("store/") ? h.name : h.path.split("/").pop()!.replace(/\.glb$/i, ""),
          url: h.preview ? `${ag.httpBase}/library/${h.preview}` : null,
        }));
      } } catch (e) { return fail(`library: ${readWhy(e, kind === "avatars" ? "the avatar roster" : "the model list")}`); }
      const pages = Math.max(1, Math.ceil(items.length / SHEET.perPage));
      const slice = items.slice((page - 1) * SHEET.perPage, page * SHEET.perPage);
      if (!slice.length) return items.length
        ? fail(`no page ${page}: there are ${items.length} ${kind} on ${pages} page${pages === 1 ? "" : "s"}, so pass a page from 1 to ${pages}`)
        : text(`there are no ${kind} to show yet`);
      const tiles = await Promise.all(slice.map(async (it) => {
        if (!it.url) return { name: it.name, data: null, mime: "", h: it.h };
        try {
          const r = await fetch(it.url, READ());
          if (r.status === 404) return { name: it.name, data: null, mime: "", h: it.h };
          if (!r.ok) return { name: it.name, data: null, mime: "", h: it.h, failed: `answered ${r.status}` };
          const type = r.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
          if (type && !type.startsWith("image/")) return { name: it.name, data: null, mime: "", h: it.h, failed: `sent ${type}, not an image` };
          return { name: it.name, data: await r.arrayBuffer(), mime: type ?? "image/png", h: it.h };
        } catch (e) { return { name: it.name, data: null, mime: "", h: it.h, failed: (e as Error).message || "the request failed" }; }
      }));
      const png = await contactSheet(tiles);
      const missed = tiles.filter((t) => t.failed).map((t) => `${t.name} (${t.failed})`);
      return { content: [
        { type: "text", text: `${kind} — page ${page}/${pages}: ${slice.map((t) => t.name).join(", ")}${page < pages ? `. More: library {kind:"${kind}", page:${page + 1}}` : ""}`
          + (missed.length ? `. Previews that couldn't be fetched: ${missed.join(", ")}` : "") },
        { type: "image", data: png.toString("base64"), mimeType: "image/png" },
      ] };

  },
  upload: async (ag, a, ctx) => {
      const forms = ["data", "text", "effect"].filter((k) => a[k] !== undefined);
      if (forms.length !== 1) return fail(`upload takes one of data, text or effect${forms.length ? ` (got ${forms.join(" and ")})` : ""}, so nothing was sent: ${UPLOAD_SHAPE}`);
      if (a.data === undefined) return HANDLERS.act(ag, { verb: "upload", args: a }, ctx, "act");
      const as = a.as == null ? "model" : String(a.as);
      if (!Object.hasOwn(UPLOAD_KINDS, as)) return fail(`upload: as is one of ${Object.keys(UPLOAD_KINDS).join(", ")} (got ${JSON.stringify(a.as)}), so nothing was sent: ${UPLOAD_SHAPE}`);
      const bytes = fromBase64(a.data);
      if (!bytes) return fail(`upload: data isn't base64, so nothing was sent: ${UPLOAD_SHAPE}`);
      const q = new URLSearchParams();
      if (as !== "model") q.set("as", as);
      else if (a.catalog !== true) q.set("catalog", "0");
      if (a.name != null) q.set("name", String(a.name));
      let r: Response, said: string;
      try { r = await fetch(`${ag.httpBase}/upload${q.size ? `?${q}` : ""}`, { method: "POST", headers: ag.readHeaders, body: bytes, signal: AbortSignal.timeout(UPLOAD_MS) });
        said = (await r.text()).trim(); }
      catch (e) { return fail((e as Error)?.name === "TimeoutError"
        ? `upload: the world's server didn't answer within ${UPLOAD_MS / 1000} s, so whether the file was stored isn't known; ${as === "avatar" ? "sending it again stores it under that name again, replacing whatever body holds the name by then" : "sending the same bytes again is safe (they get the same address)"}`
        : `upload: the world's server couldn't be reached (${(e as Error)?.message || "no reason given"}), so nothing is known to be stored; calling again may work`); }
      if (!r.ok) return fail(r.status >= 500 && r.status !== 503 && r.status !== 507 ? `upload: the world's store failed (${r.status}: ${said || "no words"}), so whether the file was stored isn't known`
        : `upload: not stored. The world's store answered ${r.status}: ${said || "(no words)"}`);
      let j: any = null;
      try { j = JSON.parse(said); } catch { }
      const where = j && typeof j === "object" ? UPLOAD_KINDS[as](j) : null;
      if (!where) return text(`stored; the world's store answered: ${said.slice(0, 400)}`);
      if (as !== "model" || typeof j.check !== "string") return text(where);
      const c: any = await CHECK_MODEL(ag, { lib: j.path }, HTTP_READ_MS);
      return text(`${where}\n${c.isError ? `its build check isn't in yet (${c.content[0].text}): measure {lib: "${j.path}", check: true} asks for it` : c.content[0].text}`);
  },
  move: async (ag, a, ctx, name) => {
      if (typeof a.to === "string" && a.to.trim().startsWith("?")) return text(ag.placeList(a.to.trim().slice(1)));
      if (ag.myOccupancy && !ag.mayVacate("menu")) return { content: [{ type: "text", text: `you're held on ${ag.socketName(ag.myOccupancy.to)}: it lets you go when the world does (vacate {escape: true} gets you up anyway)` }], isError: true };
      const mode = a.mode == null ? "walk" : String(a.mode);
      if (mode !== "walk" && mode !== "fly") return { content: [{ type: "text", text: `move: mode is "walk" (default) or "fly"` }], isError: true };
      let x: number, z: number, y: number | undefined, what = "", label: string | null = null;
      let near: { reach?: number; above?: number; below?: number; inside?: (x: number, z: number) => boolean; bodyAt?: { x: number; z: number } } = {};
      let orBeside: Destination | undefined;
      const tolerance = a.tolerance ?? 0.01;
      if (typeof a.to === "string") {
        const q = a.to.trim();
        const d = ag.destination(q);
        if (!("refusal" in d)) { ({ x, z } = d); y = d.y; near = { reach: d.reach, above: d.above, below: d.below, inside: d.inside, bodyAt: d.bodyAt }; label = d.label; orBeside = d.orBeside; }
        else {
          const r = legacyPlace(ag, q);
          if (!r) return { content: [{ type: "text", text: `move: ${d.refusal}` }], isError: true };
          ({ x, z } = r); what = ` (${r.what})`;
        }
      } else if (a.to != null || mode === "walk") {
        const to = Array.isArray(a.to) ? a.to.map(coord) : [];
        x = to[0]; z = to.length === 3 ? to[2] : to[1];
        if (to.length === 3) y = a.to[1] == null ? undefined : to[1];
        if (to.length !== 2 && to.length !== 3)
          return { content: [{ type: "text", text: "move needs to: [x, y, z] (or [x, z]) of finite numbers, or a name (a named place, a thing's id or label, a person; \"?\" lists the places)" }], isError: true };
      } else { x = NaN; z = NaN; }
      if (y != null && !Number.isFinite(y)) return { content: [{ type: "text", text: WALK_ARGS_REASON }], isError: true };
      if (((a.to != null || mode === "walk") && ![x, z].every(Number.isFinite)) || !Number.isFinite(tolerance) || tolerance < 0 || tolerance > 0.4)
        return { content: [{ type: "text", text: WALK_ARGS_REASON }], isError: true };
      if (mode === "fly") {
        const L: string[] = [];
        if (a.altitude != null && notANumber(a.altitude)) return fail("move {mode: \"fly\"}: altitude is a number of metres");
        if (!airborne(ag)) { const r = await ag.takeOff(); L.push(r.text); if (!r.ok || !airborne(ag)) return fail(L.join("\n")); }
        if (a.altitude != null) {
          const r = await ag.climbTo(Number(a.altitude)); L.push(r.text);
          if (!r.ok) return fail([...L, ag.flightStatus()].join("\n"));
        }
        if (Number.isFinite(x) && Number.isFinite(z)) {
          const r = await ag.glideTo(x, z); L.push(r.text + what);
          if (!r.ok) return fail([...L, ag.flightStatus()].join("\n"));
        }
        L.push(ag.flightStatus());
        return text(L.join("\n"));
      }
      let receipt = { refusal: null as string | null };
      const attempt = async () => {
        receipt = { refusal: ctx.stopWaiting?.() ? "superseded by the stop you sent after it" : null };
        if (receipt.refusal) return false;
        let ok = await ag.walkTo(x, z, Boolean(a.run), 90_000, tolerance, y, near, receipt);
        if (!ok && y != null && near.above == null && /^nowhere to stand/.test(receipt.refusal ?? "")) {
          const first = receipt.refusal;
          receipt = { refusal: null };
          ok = await ag.walkTo(x, z, Boolean(a.run), 90_000, tolerance, y, { ...near, above: Infinity }, receipt);
          if (!ok && !receipt.refusal) receipt.refusal = first;
        }
        return ok;
      };
      let arrived = await attempt();
      const superseded = () => /^superseded by /.test(receipt.refusal ?? "");
      const firstRefusal = receipt.refusal;
      for (let alt = orBeside; !arrived && receipt.refusal && !superseded() && alt; alt = alt.orBeside) {
        ({ x, z } = alt); y = alt.y; near = { reach: alt.reach, above: alt.above, below: alt.below, inside: alt.inside };
        arrived = await attempt();
      }
      if (!arrived && receipt.refusal && !superseded()) receipt.refusal = firstRefusal;
      const planned = receipt.refusal;
      if (!arrived && planned) return { content: [{ type: "text", text: `move refused before a step: ${planned}\nyou stand at (${ag.pos.x.toFixed(3)}, ${ag.pos.z.toFixed(3)})${what}` }], isError: true };
      const note = ag.lastWalkNote ? ` (${ag.lastWalkNote})` : "";
      const no = ag.lastWalkRefusal;
      if (!arrived && no) return { content: [{ type: "text", text: `${refusalText("move", { refused: no })}\nyou stopped at (${ag.pos.x.toFixed(3)}, ${ag.pos.z.toFixed(3)}), ${Math.hypot(ag.pos.x - x, ag.pos.z - z).toFixed(3)}m short${note}${what}` }], isError: true };
      if (!arrived) return fail(ag.walkStopReason ?? ag.walkStall ?? "walk interrupted or timed out");
      const floorNote = y != null && Math.abs(ag.pos.y - y) > 0.1 ? `; no floor at ${y.toFixed(2)} m there — you're on the floor at ${ag.pos.y.toFixed(2)} m` : "";
      const here = ag.placesAt([ag.pos.x, ag.pos.y, ag.pos.z])[0];
      const inRoom = here ? `, in ${here.place.label ?? here.place.name} (${ag.refName(here.entity.id)}/${here.place.name})` : "";
      return text(label
        ? `arrived at ${label}: (${ag.pos.x.toFixed(2)}, ${ag.pos.y.toFixed(2)}, ${ag.pos.z.toFixed(2)})${here ? `, in ${here.place.label ?? here.place.name}` : ""}${note}`
        : `arrived at (${ag.pos.x.toFixed(3)}, ${ag.pos.z.toFixed(3)}); ${Math.hypot(ag.pos.x - x, ag.pos.z - z).toFixed(3)}m from requested destination${floorNote}${inRoom}${note}${what}`);

  },
  name_place: async (ag, a) => {
      const given = [a.x, a.y, a.z].some((v: unknown) => v != null);
      if (given && ![a.x, a.z].every((v: unknown) => typeof v === "number" && Number.isFinite(v)))
        return { content: [{ type: "text", text: "name_place's coordinates need x and z (y is optional: the floor there nearest your own height) — or leave them all out to name where you stand" }], isError: true };
      if (a.y != null && !(typeof a.y === "number" && Number.isFinite(a.y)))
        return { content: [{ type: "text", text: "name_place's y, when given, must be a finite height in metres" }], isError: true };
      const at = given ? { x: a.x as number, z: a.z as number, y: a.y as number | undefined } : undefined;
      let on = a.on; if (typeof on === "string" && on.trim()) { const t = ag.thingRef(on); if ("refusal" in t) return { content: [{ type: "text", text: `name_place: ${t.refusal}` }], isError: true }; if ("id" in t) on = t.id; }
      return act(await ag.namePlace(String(a.name ?? ""), { on, label: a.label, remove: a.remove === true, at }));
  },
  face: async (ag, a, ctx, name) => {
      if (a.target) {
        let tid = String(a.target); if (!ag.people.has(tid)) { const t = ag.thingRef(tid); if ("refusal" in t) return { content: [{ type: "text", text: `face: ${t.refusal}` }], isError: true }; if ("id" in t) tid = t.id; }
        const person = ag.people.get(tid)?.pose?.p;
        let p: number[] | undefined = person;
        if (!p && ag.entities.has(tid)) { const w = ag.worldPointOf(tid); if ("why" in w) return fail(`face: you didn't turn, since where ${a.target} is can't be worked out here: ${w.why}${partHint(w.why)}`); p = w.pos; }
        if (!p) return fail(`nothing here is called "${a.target}", so you didn't turn; look lists who and what is around you`);
        ag.face(p[0], p[2]);
      } else if (a.x != null && a.z != null) ag.face(Number(a.x), Number(a.z));
      else return fail('face needs x and z, or a target, so you didn\'t turn: face {x: 4, z: -2} or face {target: "<an id from look>"}');
      return text("facing");

  },
  stop: async (ag, a, ctx, name) => { ag.stop(true); return text("stopped"); },
  unstuck: async (ag) => { const r = await ag.unstuck(); return r.ok ? text(r.text) : fail(r.text); },
  respawn: async (ag) => { const r = await ag.respawnAsked(); return r.ok ? text(r.text) : fail(r.text); },
  say: async (ag, a, ctx, name) => {
      if (typeof a.text !== "string" || a.text.length === 0) {
        return { content: [{ type: "text", text: `say refused: \`text\` is required and must be a non-empty string, so nothing was said; you sent ${shown(a.text)}` }], isError: true };
      }
      const wantsSpoken = a.spoken === true || a.utt !== undefined || a.t0 !== undefined;
      const uttOk = typeof a.utt === "number" && Number.isSafeInteger(a.utt) && a.utt >= 0;
      const t0Ok = a.t0 === undefined || (typeof a.t0 === "number" && Number.isFinite(a.t0));
      const trioOk = a.spoken === true && uttOk && t0Ok;
      if (wantsSpoken && !trioOk) {
        return { content: [{ type: "text", text: `spoken-say refused, so nothing was said: a spoken line needs spoken: true and utt a non-negative integer, and t0, if given, a finite number (you sent spoken ${shown(a.spoken)}, utt ${shown(a.utt)}, t0 ${shown(a.t0)}). Sent as plain text it would lose its performance link. For an ordinary say, send only text.` }], isError: true };
      }
      const extra = trioOk
        ? { spoken: true as const, utt: a.utt, ...(typeof a.t0 === "number" ? { t0: a.t0 } : {}), ...(typeof a.to === "string" && a.to ? { to: a.to } : {}) }
        : (typeof a.to === "string" && a.to ? { to: a.to } : undefined);
      const sent = cutSpeech(a.text);
      const r: any = await ag.say(sent, extra);
      if (r && r.ok === false && r.refused?.code === "timeout") return { content: [{ type: "text", text: "say: the world didn't confirm it in time — it may still have landed; look (or catch_up) before saying it again" }], isError: true };
      if (r && r.ok === false) return refusedBy(r, "say");
      return text(sent.length < a.text.length ? `said — only its first ${[...sent].length} characters were sent; say the rest in another call` : "said");

  },
  pose: async (ag, a, ctx, name) => {
      if (a.clear === true) {
        if (a.target) { const t0 = Date.now(); ag.puppet(String(a.target), puppetPose(null));
          const no = await presenceRefusal(ag, t0, String(a.target));
          if (no) return { content: [{ type: "text", text: `anim {stop} refused (consent class: pose): ${no}` }], isError: true };
          return text(`asked ${a.target} to release their pose. They decide whether to.`); }
        ag.setPose(null);
        return text("released pose");
      }
      if (a.ragdoll === true) {
        if (a.target) {
          const to = String(a.target); const t0 = Date.now();
          ag.puppet(to, { ragdoll: true });
          const no = await presenceRefusal(ag, t0, to);
          if (no) return { content: [{ type: "text", text: `anim {ragdoll} refused (consent class: shove): ${no}` }], isError: true };
          return text(`asked ${to} to go limp (the server passed it on; their body has the last word)`);
        }
        ag.knockDown(ag.name, null, "goes limp");
        return text("you go limp and fall — walking, or anim {stop: true}, stands you back up");
      }
      if (a.posture != null) {
        const kind = String(a.posture);
        const clip = { sit: "sit", sitchair: "sitchair", lie: "lie", stand: "idle" }[kind];
        if (!clip) return { content: [{ type: "text", text: "pose: posture is sit (on the ground), sitchair (chair height), lie or stand" }], isError: true };
        ag.setPosture(clip);
        if (ag.pendingVacate) await ag.pendingVacate;
        return text(kind === "stand" ? "you stand up" : `you ${kind === "lie" ? "lie down" : "sit down"} — walking stands you back up`);
      }
      if (a.name != null) {
        if (a.bones != null) return { content: [{ type: "text", text: "pose: a name OR bones, not both" }], isError: true };
        const n = String(a.name);
        if (n === WINGS_FOLDED) return act(await ag.foldWings(true));
        return text(`no pose named "${n}" on this body — it holds what it held (its default). Known by name: ${WINGS_FOLDED}. Or pose inline with bones.`);
      }
      if (a.wings != null) {
        const w = String(a.wings);
        if (w !== "fold" && w !== "open") return { content: [{ type: "text", text: `pose: wings is "fold" or "open"` }], isError: true };
        return act(await ag.foldWings(w === "fold"));
      }
      const target = a.target ? String(a.target) : null;
      const avatar = target ? ag.people.get(target)?.avatar : ag.avatar;
      const rig = avatar ? await rigBonesFor(ag.httpBase, avatar) : null;
      if (a.bones == null) {
        if (!rig) return fail(`can't read ${target ? `${target}'s` : "your"} rig to list its bones. Humanoid names always work: ${HUMANOID_BONES.join(", ")}.`);
        const humanoid = Object.entries(rig.humanoidOf).map(([raw, vrm]) => vrm === raw ? vrm : `${vrm} (${raw})`);
        const other = rig.bones.filter((b) => !Object.hasOwn(rig.humanoidOf, b) && !rig.aboveHips.includes(b));
        return text(`${target ? `${target}'s` : "your"} rig — humanoid bones (by VRM name): ${humanoid.join(", ")}.`
          + ` Other bones (by their own name): ${other.length ? other.join(", ") : "none"}.`
          + `${rig.aboveHips.length ? ` Not poseable (above the hips; move hips instead): ${rig.aboveHips.join(", ")}.` : ""}`);
      }
      const v = validatePose(a.bones, { rig });
      const note = poseReport(v);
      const replace = !!a.replace;
      if (!v.accepted.length && !(v.released.length && !replace)) {
        return fail(`no pose set — nothing usable in \`bones\`.${note ? ` ${note}.` : ""}`
          + " Want a sparse map of bone name to [x,y,z,w] or {q, t, s}, e.g."
          + ' {"leftUpperArm": [0, 0, -0.9, 0.44], "hips": {"t": [0, -0.4, 0]}}. anim {joints: {}} lists your rig\'s.');
      }
      const what = `${v.accepted.length} bone(s)${v.custom.length ? ` (${v.custom.length} beyond the humanoid set: ${v.custom.join(", ")})` : ""}`
        + `${v.released.length && !replace ? `, releasing ${v.released.join(", ")}` : ""}`;
      if (target) {
        const t0 = Date.now();
        ag.puppet(target, puppetPose(v.pose, replace));
        const no = await presenceRefusal(ag, t0, target);
        if (no) return { content: [{ type: "text", text: `anim refused (consent class: pose): ${no}` }], isError: true };
        return text(`asked ${target} to ${replace ? "hold a pose (replacing theirs)" : "pose"} ${what}`
          + `${note ? ` — ${note}` : ""}. They decide whether to take it.`);
      }
      const hold = !!a.hold;
      const next = mergePose(replace ? null : (ag.heldPoseAuthored ? ag.heldPose : null), v.pose);
      ag.setPose(next, hold);
      const held = Object.keys(next ?? {});
      return text(`${replace ? "holding a pose over" : "posed"} ${what}`
        + `${!replace && held.length ? `; now holding ${held.length} bone(s) in all` : ""}${!held.length ? " — nothing is held now" : ""}`
        + `${note ? ` — ${note}` : ""}`
        + `${hold && held.length ? ". It stays through walking — anim {stop: \"live\"} drops it." : ""}`);

  },
  reach: async (ag, a, ctx, name) => {
      if (a.release === true) {
        if (a.limb != null && typeof a.limb !== "string") return fail("reach {release}'s `limb`, when given, is one limb's name, such as rightHand; leave it out to release every reach");
        return act(ag.releaseReach(a.limb ?? null));
      }
      const hasName = a.who != null || a.point != null;
      const hasXYZ = typeof a.x === "number" && typeof a.y === "number" && typeof a.z === "number";
      if (!hasName && !hasXYZ) {
        const sent = [a.x, a.y, a.z].some((v) => v !== undefined) ? `; you sent x ${shown(a.x)}, y ${shown(a.y)}, z ${shown(a.z)}` : "";
        return fail(`reach needs a target, so nothing was reached: point for a contact point on your own body, who and point for one on someone else's, or x, y and z as numbers for a point (space 'world' by default, 'self' for your own frame, or a participant id for theirs)${sent}`);
      }
      let target: Record<string, unknown>;
      if (hasName) {
        const whoId = String(a.who ?? ag.name);
        const targetAvatar = whoId === ag.name ? ag.avatar : ag.people.get(whoId)?.avatar;
        const targetContacts = (targetAvatar ? await contactsFor(ag.httpBase, targetAvatar).catch(() => null) : null) ?? CONTACT_POINTS;
        const avail = Object.keys(targetContacts);
        const examplePt = avail.includes("shoulder_l") ? "shoulder_l" : (avail[0] ?? "center");
        if (a.point == null) return fail(`reaching for someone needs point too, the contact point on them, so nothing was reached: reach {who: ${JSON.stringify(String(a.who))}, point: ${JSON.stringify(examplePt)}}; the points are ${avail.join(", ")}`);
        const pt = canonicalPoint(String(a.point), targetContacts);
        if (!pt) return fail(`there's no contact point called ${shown(a.point)}, so nothing was reached; the points are ${avail.join(", ")}`);
        target = { who: whoId, point: pt, ...(typeof a.standoff === "number" ? { standoff: a.standoff } : {}) };
      } else {
        target = { p: [a.x, a.y, a.z], ...(typeof a.space === "string" ? { space: a.space } : {}) };
      }
      const r = await ag.reach(typeof a.limb === "string" ? a.limb : undefined, target,
        a.palm === false ? { palm: false } : {});
      return r.ok ? text(r.text) : { content: [{ type: "text", text: r.text }], isError: true };

  },
  animate: async (ag, a, ctx, name) => {
      const looped = a.looped === true || a.loop === true;
      if (a.name != null) {
        if (a.tracks != null) return { content: [{ type: "text", text: "animate: a name OR tracks, not both" }], isError: true };
        const n = String(a.name);
        if (!/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(n)) return { content: [{ type: "text", text: `animate: "${n}" isn't a clip name (letters, digits, - and _)` }], isError: true };
        if (a.target) return { content: [{ type: "text", text: "animate {name} plays on your own body; to animate someone else, send tracks (they decide)" }], isError: true };
        if (looped) { ag.setPosture(n); if (ag.pendingVacate) await ag.pendingVacate; return text(`playing "${n}", looped — until another action (a walk, a posture, another animation)`); }
        ag.playOnce(n); return text(`playing "${n}" once — everyone sees it`);
      }
      const v = validateTracks(a.tracks);
      const note = poseReport(v);
      if (!v.accepted.length) {
        return fail(`nothing played — no usable tracks.${note ? ` ${note}.` : ""}`
          + ' Want bone -> keyframes, e.g. {"leftUpperArm": [{"t": 0, "q": [0,0,0,1]},'
          + ' {"t": 0.5, "q": [0,0,-0.7,0.7]}]}.');
      }
      const dur = Number(a.dur);
      if (!Number.isFinite(dur) || dur <= 0) return fail(`animate needs dur, the length in seconds and more than 0, so nothing played; you sent ${shown(a.dur)}`);
      const span = tracksSpan(v.tracks);
      const cut = span > dur ? ` — note dur ${dur}s cuts keyframes that run to ${span}s` : "";
      const spec = { dur, loop: looped, tracks: v.tracks, replace: !!a.replace };
      if (a.target) {
        const t0 = Date.now();
        ag.puppet(String(a.target), { anim: spec });
        const no = await presenceRefusal(ag, t0, String(a.target));
        if (no) return { content: [{ type: "text", text: `anim refused (consent class: pose): ${no}` }], isError: true };
        return text(`sent a ${dur}s animation over ${v.accepted.length} bone(s) to ${a.target}`
          + `${note ? ` — ${note}` : ""}${cut}. They decide whether to play it.`);
      }
      ag.animate(spec);
      return text(`playing a ${dur}s animation over ${v.accepted.length} bone(s): ${v.accepted.join(", ")}`
        + `${note ? ` — ${note}` : ""}${cut}`);

  },
  activity: async (ag, a, ctx, name) => {
      const hasMaxHearing = (Object.hasOwn(a, "max_hearing_radius") && a.max_hearing_radius !== undefined)
        || (Object.hasOwn(a, "earmuffs") && a.earmuffs !== undefined);
      const rawMaxHearing = Object.hasOwn(a, "max_hearing_radius") && a.max_hearing_radius !== undefined ? a.max_hearing_radius : a.earmuffs;
      if (hasMaxHearing && rawMaxHearing !== null && (typeof rawMaxHearing !== "number" || !Number.isFinite(rawMaxHearing) || rawMaxHearing < 0)) {
        return fail("max_hearing_radius takes radius (metres >= 0.5) or null/0 to turn off");
      }
      const opts: { pulseSec?: number; radiusM?: number } = {};
      if (typeof a.pulse_sec === "number") opts.pulseSec = a.pulse_sec;
      if (typeof a.radius_m === "number") opts.radiusM = a.radius_m;
      const cur = ag.setActivity(opts);
      const talkAtSet = typeof a.talk_at === "boolean" ? a.talk_at : undefined;
      if (talkAtSet !== undefined) ag.setTalkAt(talkAtSet);
      const wakeOnSaySet = typeof a.wake_on_say === "boolean" ? a.wake_on_say : undefined;
      if (wakeOnSaySet !== undefined) ag.setWakeOnSay(wakeOnSaySet);
      let maxHearingVal: number | null | undefined;
      if (hasMaxHearing) {
        maxHearingVal = ag.setMaxHearingRadius(rawMaxHearing === 0 || rawMaxHearing === null ? null : Number(rawMaxHearing));
      }
      const patch: { pulseSec?: number; radiusM?: number; talkAt?: boolean; wakeOnSay?: boolean; maxHearingRadius?: number | null } = {
        ...(opts.pulseSec != null ? { pulseSec: cur.pulseSec } : {}),
        ...(opts.radiusM != null ? { radiusM: cur.radiusM } : {}),
        ...(talkAtSet !== undefined ? { talkAt: ag.talkAt } : {}),
        ...(wakeOnSaySet !== undefined ? { wakeOnSay: ag.wakeOnSay } : {}),
        ...(hasMaxHearing ? { maxHearingRadius: maxHearingVal ?? null } : {}),
      };
      if (Object.keys(patch).length) {
        ctx.rememberActivity?.(patch);
      }
      const capWord = ag.maxHearingRadius != null ? `${ag.maxHearingRadius}m` : "off (world range)";
      const floorLine = ` Talk-at: ${ag.talkAt ? "on" : "off"}. Wake-on-say: ${ag.wakeOnSay ? "on" : "off"}. Max hearing radius: ${capWord}.`;
      if (!ctx.canPush()) {
        const held = ctx.heldActivity.splice(0);
        const status = cur.pulseSec === 0
          ? "your activity sense is OFF (pulse_sec 10–3600 turns it on)"
          : `your activity sense: one digest per ${cur.pulseSec}s while something happens within ${cur.radiusM}m of you`;
        return text(`${status}.${floorLine} Your host has no push channel, so digests cannot arrive on their own — they are HELD (last 8) and handed over each time you call this tool.` +
          (held.length ? `\nheld since your last call:\n${held.join("\n")}` : `\nnothing held since your last call.`));
      }
      return text((cur.pulseSec === 0
        ? `your activity sense is OFF — no ambient digests. Turn it back on with pulse_sec (10–3600s); radius stays ${cur.radiusM}m.`
        : `your activity sense: one digest per ${cur.pulseSec}s while something happens within ${cur.radiusM}m of you — delivered on the world channel tagged "activity" (metadata {activity: true}), never a mention. Wake rules matching that tag give you regular wakes exactly as long as there is life nearby. Settings persist across your sessions.`) + floorLine);

  },
  catch_up: async (ag, a, ctx, name) => {
      const hasSince = typeof a.since === "number" && Number.isFinite(a.since);
      const from = hasSince ? a.since : (ctx.cursor.caughtUpTo ?? -1);
      const includeLocal = hasSince || ctx.cursor.caughtUpTo !== null;
      const n = Number(a.limit ?? 60), limit = Number.isFinite(n) ? Math.min(200, Math.max(1, Math.floor(n))) : 60;
      const covered = ag.lastSeq;
      const { said, more, floored, failed, error, truncated, fromLocal, hasPriorLocal, serverFirstSeq } = await ag.firstSaidSince(from, limit, { includeLocal });
      if (error) return { content: [{ type: "text", text: `catch_up: ${error}` }], isError: true };
      if (failed) return { content: [{ type: "text", text: `catch_up: the world didn't answer the history read; nothing was read, so you are still at seq ${from} — call again` }], isError: true };
      ctx.cursor.caughtUpTo = more ? said[said.length - 1].seq : Math.max(from, covered, said[said.length - 1]?.seq ?? -1);
      const showFloor = floored && (from < 0 || hasSince);
      const priorNote = !includeLocal && hasPriorLocal
        ? " (your local transcript also holds earlier speech from prior visits — call catch_up {since: 0} to read back)"
        : "";
      const floorHint = showFloor
        ? (fromLocal
          ? " (includes your local transcript from earlier visits — speech from before your first visit or while you were away isn't shown without the readChat permission)"
          : " (speech is arrival-only for you here — anything said before you arrived isn't shown without the readChat permission)")
        : "";
      if (!said.length) return text(`nothing said since seq ${from}. You are up to seq ${ctx.cursor.caughtUpTo}.${floorHint}${priorNote}`);
      const lines = said.map((m) => `[${m.seq}] ${m.who}: ${m.text}`);
      const truncEnd = serverFirstSeq ?? said[0].seq;
      const whWindow = from >= 0 ? `{after: ${from}, before: ${truncEnd}}` : `{before: ${truncEnd}}`;
      const older = truncated ? `\n(older says between seq ${from} and ${truncEnd} were not read — more than 20,000 unread; world_history ${whWindow} reads them)` : "";
      const floorNote = showFloor ? `\n${floorHint.trim()}` : "";
      const priorLine = priorNote ? `\n${priorNote.trim()}` : "";
      return text(`${said.length} message(s) since seq ${from} (now at ${ag.lastSeq}):\n${lines.join("\n")}${older}${more ? "\n(more remain: call catch_up again)" : ""}${floorNote}${priorLine}`);

  },
  create: async (ag, a, ctx, name) => {
      if (a.id !== undefined && a.id !== null && (typeof a.id !== "string" || !a.id.trim()))
        return { content: [{ type: "text", text: "create's id, when given, is a placeholder ('$lamp'); omit it (or pass null) and the authority mints one" }], isError: true };
      const args: Record<string, unknown> = { ...a }; if (a.id == null) delete args.id;
      const turn = atToWire(a.at); if ("err" in turn) return fail(turn.err);   // the tool's angle door: rot (degrees) | rot_rad → q
      if (turn.said) args.at = turn.at;
      if (typeof a.from === "string" && !/^sha256:/.test(a.from)) { const t = namedThings(ag, { from: a.from }, ["from"]); if ("err" in t) return t.err; args.from = t.args.from; a = { ...a, from: t.args.from }; }
      if (a.place && typeof a.place === "object" && !Array.isArray(a.place)) { const t = namedThings(ag, a.place as any); if ("err" in t) return t.err; args.place = t.args; }
      const comps = a.components && typeof a.components === "object" ? a.components as any : null;
      const somewhere = a.place != null || a.at != null || comps?.transform != null;
      const ahead = [ag.pos.x + Math.sin(ag.yaw) * 2, ag.pos.z + Math.cos(ag.yaw) * 2];
      const bodiless = a.model == null && comps?.model == null && comps?.mesh == null;
      if (a.from == null && bodiless && comps?.light && !a.place && !comps?.transform) {
        const pt = Array.isArray(a.at) ? a.at.map(coord) : null;
        if (pt && ((pt.length !== 2 && pt.length !== 3) || !pt.every(Number.isFinite))) return { content: [{ type: "text", text: `create: ${AT_WORDS}` }], isError: true };
        const x = pt ? pt[0] : ahead[0], z = pt ? (pt.length === 3 ? pt[2] : pt[1]) : ahead[1];
        const y = pt && pt.length === 3 ? pt[1] : ag.heightAt(x, z) + 1.6;
        args.components = { ...comps, light: { ...comps.light }, transform: { pos: [x, y, z] } };
        if (pt) delete args.at;
      } else if (a.from == null && Array.isArray(a.at)) {
        const pt = a.at.map(coord);
        if ((pt.length !== 2 && pt.length !== 3) || !pt.every(Number.isFinite)) return { content: [{ type: "text", text: `create: ${AT_WORDS}` }], isError: true };
        delete args.at;
        if (pt.length === 3 || bodiless) args.components = { ...(comps ?? {}), transform: { ...(comps?.transform ?? {}), pos: pt.length === 3 ? pt : [pt[0], ag.heightAt(pt[0], pt[1]), pt[1]] } };
        else args.place = { ...(args.place && typeof args.place === "object" ? args.place : {}), at: pt };
      } else if (!somewhere && a.from == null) {
        if (bodiless) args.components = { ...(comps ?? {}), transform: { pos: [ahead[0], ag.heightAt(ahead[0], ahead[1]), ahead[1]] } };
        else args.place = { at: ahead };
      } else if (a.from != null) {
        if (/^sha256:/.test(String(a.from))) { const want = String(a.from).slice(7).toLowerCase(); const lib = ag.worldBlueprints();
          const hits = Object.keys(lib).filter((h) => h.startsWith(want));
          if (!hits.length) return { content: [{ type: "text", text: `create: no blueprint here whose hash starts "${want}" (the blueprints tool lists them)` }], isError: true };
          if (hits.length > 1) return { content: [{ type: "text", text: `create: "${want}" matches ${hits.length} blueprints — give more of the hash` }], isError: true };
          args.from = `sha256:${hits[0]}`; }
        const blueprint = String(a.from).startsWith("sha256:");
        const src: any = blueprint ? null : ag.foldRecord(String(a.from));
        const pt = Array.isArray(a.at) ? a.at.map(coord) : null;
        if (pt) {
          if ((pt.length !== 2 && pt.length !== 3) || !pt.every(Number.isFinite)) return { content: [{ type: "text", text: `create: with from, ${AT_WORDS}` }], isError: true };
          const y = pt.length === 3 ? pt[1] : Number.isFinite(src?.pos?.[1]) ? Number(src.pos[1]) : ag.heightAt(pt[0], pt[1]);
          args.at = { pos: pt.length === 3 ? pt : [pt[0], y, pt[1]] };
        } else if (a.at == null && blueprint) args.at = { pos: [ahead[0], ag.heightAt(ahead[0], ahead[1]), ahead[1]], q: [0, Math.sin(ag.yaw / 2), 0, Math.cos(ag.yaw / 2)] };
      }
      const r: any = await ag.request("create", args);
      if (!r?.ok) { const f = refusedBy(r, "create");   // the authority's at words teach the wire's {pos, yaw}: say the tool's too
        if (a.at != null && /\byaw\b/.test(f.content[0].text)) f.content[0].text += `\n(the create tool's ${AT_WORDS})`;
        return f; }
      const made = (r.notes ?? []).find((n: any) => n?.copied)?.as ?? r.refs?.[0]?.id ?? (r.would ?? []).find((o: any) => o?.op === "create")?.id ?? Object.keys(r.after ?? {})[0];
      const id = (typeof a.id === "string" ? r.ids?.[a.id] : null) ?? made ?? "?";
      const pos = r.after?.[id]?.transform?.pos;
      return text(`${a.dry ? "would create" : "created"} [${a.dry ? id : ag.handle(id)}]${a.model ? ` ${modelWord(a.model)}` : ""}${Array.isArray(pos) ? ` at (${pos.map((v: number) => (+v).toFixed(2)).join(", ")})` : ""} — id ${id}${turn.said ? `\nturned ${turn.said}` : ""}${r.notes?.length ? `\nnotes: ${JSON.stringify(r.notes).slice(0, 600)}` : ""}`);

  },
  place: async (ag, a, ctx, name) => {
      const t = namedThings(ag, a); if ("err" in t) return t.err; a = t.args;
      const r: any = await ag.request("place", { ...a });
      if (!r?.ok) return refusedBy(r, "place");
      const where = r.notes?.find((n: any) => n.placed)?.placed;
      return text(`${a.dry ? "would place" : "placed"} ${a.id}${where ? `: ${JSON.stringify(where).slice(0, 400)}` : ""}${r.notes?.length ? `\nnotes: ${JSON.stringify(r.notes.filter((n: any) => !n.placed)).slice(0, 600)}` : ""}`);

  },
  act: async (ag, a, ctx) => {
      const verb = String(a.verb ?? ""), args = (a.args && typeof a.args === "object" ? a.args : {}) as Record<string, any>;
      { const bad = grantsFor(ag, verb, args); if (bad) return { content: [{ type: "text", text: bad }], isError: true }; }
      if (Object.hasOwn(BODY_VERBS, verb)) return BODY_VERBS[verb](ag, args, ctx, verb);
      if (typeof args.who === "string") { const rw = await resolveWho(ag, args.who, verb); if ("err" in rw) return rw.err; args.who = rw.who; }
      const keysOf = (v: unknown) => THING_KEYS.filter((k) => (k !== "to" || v === "put") && k !== "target");   // put's to is a thing (its socket); elsewhere to may be a person or a point
      const keys = keysOf(verb);
      const named = namedThings(ag, args, keys); if ("err" in named) return named.err;
      if (verb === "batch" && Array.isArray(named.args.requests)) {
        const reqs = [];
        for (const q of named.args.requests) {
          if (!q || typeof q !== "object" || !q.args || typeof q.args !== "object") { reqs.push(q); continue; }
          const n = namedThings(ag, q.args, keysOf(q.verb)); if ("err" in n) return n.err;
          reqs.push({ ...q, args: n.args });
        }
        named.args = { ...named.args, requests: reqs };
      }
      const r = await ag.request(verb, named.args);
      const reply = r ?? { ok: false };
      if (reply.ok && verb === "report-picture") return { content: [{ type: "image", data: reply.picture.data, mimeType: reply.picture.type }] };
      const scriptFell = reply.ok && reply.script && typeof reply.script === "object" && !SCRIPT_RAN.has(reply.script.status);
      return { content: [{ type: "text", text: JSON.stringify(reply, null, 1) }], ...(reply.ok && !scriptFell ? {} : { isError: true }) };
  },
  travel: async (ag, a, ctx, name) => {
      if (!ctx.travel) return { content: [{ type: "text", text: "travel isn't available on this server: it fronts a single world, so you stayed where you are; its operator chooses that world (WORLD_NAME)" }], isError: true };
      return await ctx.travel(String(a.world ?? "").trim());

  },
  leave: async (ag, a, ctx, name) => {
      if (!ctx.leave) return { content: [{ type: "text", text: "leave isn't available on this server: it fronts a single world without session travel" }], isError: true };
      return await ctx.leave();
  },
  worlds: async (ag, a, ctx, name) => {
      let r: Response;
      const WORLDS_MS = 4_000;
      try { r = await fetch(`${ag.httpBase}/worlds`, { signal: AbortSignal.timeout(WORLDS_MS), headers: ag.readHeaders }); }
      catch (e) { return { content: [{ type: "text", text: `worlds: the world server didn't answer (${(e as Error).message}), so the list isn't known; try again in a moment` }], isError: true }; }
      if (!r.ok) return { content: [{ type: "text", text: `worlds: the world server answered ${r.status}, so the list isn't known; try again in a moment` }], isError: true };
      // the body read has the same bound as the headers: a stall or a body that isn't JSON is an unknown list (door-unit-test)
      let body: { worlds?: { name: string; loaded?: boolean; access?: string; you?: string; people?: ({ id: string; declares?: string } | string)[] }[] } | null;
      try { body = await r.json(); }
      catch (e) { const n = (e as Error)?.name; return { content: [{ type: "text", text: n === "TimeoutError" ? `worlds: timed out after ${WORLDS_MS / 1000}s reading server response; try again shortly`
        : n === "SyntaxError" ? "worlds: server returned invalid JSON; could not load world list"
          : `worlds: connection closed while reading world list (${(e as Error)?.message || "unknown error"}); try again shortly` }], isError: true }; }
      // JSON with no list in it (null, an array, an object without worlds) is no answer either, not a known empty map
      if (!Array.isArray(body?.worlds)) return { content: [{ type: "text", text: "worlds: server response is missing the worlds list" }], isError: true };
      const list = body.worlds;
      const isAttached = ctx.attached ? ctx.attached() : true;
      if (isAttached && !list.some((w) => w.name === ag.world)) list.push({ name: ag.world, loaded: true, people: [] });
      list.sort((x, y) => (isAttached && x.name === ag.world ? -1 : isAttached && y.name === ag.world ? 1 : x.name.localeCompare(y.name)));
      const pol = ctx.worldPolicy;
      const lines = list.map((w) => {
        const here = isAttached && w.name === ag.world;
        const who = (w.people ?? []).map((p) => (typeof p === "string" ? p : p.declares ? `${p.id} (${p.declares})` : p.id));
        // one count of participants: who declared nothing is undeclared, never assumed human (PROTOCOL §6a)
        const occupancy = who.length ? `${who.length} participant${who.length === 1 ? "" : "s"}: ${who.join(", ")}` : (w.loaded ? "empty" : "empty, not loaded");
        const accessLabel = w.access === "invite-only" ? "invite-only" : w.access === "watch" ? "watch only" : w.access === "signed-in" ? "signed-in only" : w.access === "open" ? "open to guests" : "";
        const may = here ? "you are here"
          : pol && !pol.canJoin(w.name) ? "outside the worlds your credential is limited to"
            : w.you === "watch" ? "you may watch, not travel in"
              : pol ? "may travel" : "";
        return `- ${w.name}${here ? " ←" : ""}${accessLabel ? ` (${accessLabel})` : ""}: ${occupancy}${may ? ` — ${may}` : ""}`;
      });
      const foot = pol
        ? "`travel` goes to worlds that exist: joining never founds one here (founding a world is a browser action today; no MCPL tool does it)."
        : ctx.travel ? "" : "This server fronts a single world; there is no travel from here.";
      return text(`Worlds on this server (${list.length}):\n${lines.join("\n")}${foot ? `\n${foot}` : ""}`);
  },
  measure: async (ag, a, ctx, name) => {
      { const t = namedThings(ag, a, ["id"]); if ("err" in t) return t.err; a = t.args; }
      if (a.check === true) return CHECK_MODEL(ag, a);
      const base = ag.httpBase;
      const q = a.id
        ? `world=${encodeURIComponent(ag.world)}&id=${encodeURIComponent(String(a.id))}`
        : a.lib ? `lib=${encodeURIComponent(String(a.lib))}` : null;
      if (!q) return fail("measure wants {id} (a placed thing) or {lib} (a library model)");
      let d: any;
      let status = 0;
      try { const r = await fetch(`${base}/geom?${q}`, { headers: ag.readHeaders, ...READ() }); status = r.status;
        if (r.status === 401 || r.status === 403) return fail(`measure: nothing was measured; ${keyRefused(r.status)}`);
        try { d = await r.json(); } catch (e) { const n = (e as Error)?.name; return fail(n === "TimeoutError" ? `measure: nothing was measured; ${readWhy(e, "the geometry")}`
          : n === "SyntaxError" ? `measure: server returned ${r.status} with invalid JSON`
            : `measure: connection closed while reading geometry (${(e as Error)?.message || "unknown error"}); try again shortly`); } }
      catch (e) { return fail((e as Error)?.name === "TimeoutError" ? `measure: nothing was measured; ${readWhy(e, "the geometry")}` : `measure: the world server didn't answer (${String((e as Error)?.message ?? e)}), so nothing was measured; try again in a moment`); }
      if (d.error || status < 200 || status > 299) return fail(`measure: the world server answered ${status}${d.error ? ` (${d.error})` : ""}, so nothing was measured${status === 429 && Number(d.retryAfter) > 0 ? `; try again in ${Number(d.retryAfter)}s` : ""}`);
      const g = d.geometry ?? d;
      if (!g?.bbox) return fail("no geometry available for that (parsing offline, or a light)");
      const L: string[] = [];
      const s = g.bbox.size;
      L.push(`${a.id ? `[${ag.refName(String(d.id))}] ${d.model ?? ""}` : d.model ?? a.lib} — ${s[0]}×${s[1]}×${s[2]}m, ${g.tris} tris${g.sampled ? " (sampled)" : ""}`);
      if (a.id) L.push(`placed at (${d.pos.map((n: number) => n.toFixed(2)).join(", ")})${d.parent ? ` in ${d.parent.to}'s frame` : ""} rot [${rotDegOf(Array.isArray(d.q) && d.q.length === 4 ? d.q : qFromYaw(d.yaw ?? 0)).map((n: number) => +n.toFixed(2)).join(", ")}]°${d.scale !== 1 ? ` scale ${d.scale}` : ""}${d.parent ? ` — mounted on ${d.parent.to}` : ""}`);
      if (g.topSurfaces?.length) {
        L.push(`flat zones (local frame, biggest first) — a center is a socket pos verbatim:`);
        for (const f of g.topSurfaces.slice(0, 5)) {
          const cx = +((f.x[0] + f.x[1]) / 2).toFixed(2), cz = +((f.z[0] + f.z[1]) / 2).toFixed(2);
          L.push(`  y=${f.y}  ${(f.x[1] - f.x[0]).toFixed(2)}×${(f.z[1] - f.z[0]).toFixed(2)}m  area ${f.area}m²  → pos [${cx}, ${f.y}, ${cz}]`);
        }
      } else L.push("no up-facing flat zones found (nothing seat-like)");
      if (g.nodes?.length) L.push(`named parts: ${g.nodes.map((n: any) => `${n.name} @[${n.center.join(",")}]`).join(" · ")}${g.nodesMore ? `. The summary lists the first ${g.nodes.length} named parts, and the model has ${g.nodesMore} more` : ""}`);
      if (g.orphans?.length) L.push(`⚠ orphan nodes in the FILE, rendered by NOBODY (broken export — do not target): ${g.orphans.join(", ")}`);
      if (a.id && Object.keys(recordComponents(d)).length) L.push(`components already on it: ${Object.keys(recordComponents(d)).join(", ")}`);
      return text(L.join("\n"));

  },
  inspect: async (ag, a) => {
      { const t = namedThings(ag, a, ["id"]); if ("err" in t) return t.err; a = t.args; }
      const id = String(a.id ?? "");
      // how a thing is made (its components, scripts, provenance), @world's included, is the inspect permission's
      // (perceive.js, as the authority's inspect); look is perception
      const noInspect = () => fail(`inspect: how a thing is made takes the inspect permission, which you don't hold here; look() shows what anyone can see of [${ag.handle(id)}], and an owner can give inspect to a role`);
      if (id === WORLD_ID) { if (!ag.inspects()) return noInspect();
        const schema = worldSchema(ag.st, { now: Date.now() });
        if (a.json) return text(JSON.stringify(faceSchema(schema)));   // degree rows in degrees, as the text shows and edit takes them
        return text(`[${WORLD_ID}] the world entity — ${describeWorld(ag.st, Date.now())}`
          + `\ncomponents: ${schema.sections.list.map((c: any) => `${c.title}${c.present ? "" : ` (${absentWord(c.type)})`}`).join(", ")} — an alias of what @world stores: edits go out as one request setting its sky, environment, ground, terrain or grass (the editWorld permission; the terrain takes build)`
          + `\n${describeSchema(schema, { verbsHint: false })}`
          + groundPieces(ag)
          + `\nedit {id: "${WORLD_ID}", set: {"sky.hours": 17.5, "sky.clouds": "cirrus", "weather.state": "rain", "terrain.amplitude": "+=1", "grass.density": 1.4, "grass.mow": true}} — relative math works on every number.`);
      }
      const rec = ag.foldRecord(id) as any;
      if (!rec || !ag.seesThing(id)) return fail(`inspect: no placed thing "${id}" here (ids are in look() and hierarchy)`);
      if (!ag.inspects()) return noInspect();
      const world = foldWorld(ag);
      const gi = rec["gi-volume"] ? await bakeAt(ag, id, rec["gi-volume"].bake) : null;
      const schema = inspectSchema(rec, id, { world, gi: () => gi, box: rec.model ? await ag.modelBox(String(rec.model)) : null, videoStates: ag.videoStates });
      if (a.json) return text(JSON.stringify(faceSchema(schema)));   // degree rows in degrees, as the text shows and edit takes them
      const kids = childrenOf(world, id);
      const drawn = ag.drawnModelOf(id); const head = `[${ag.handle(id)}] ${drawn ? modelWord(drawn) : kindHint(rec)}${rec?.label ? ` "${rec.label}"` : ""} — id ${id} (minted, never renamed: its label is its name)`
        + `\nparent: ${rec.parent ? `${ag.socketName(rec.parent.to)} — its Transform below is LOCAL to ${rec.parent.to}` : "none (a root: its Transform is the world's)"}`
        + `\nchildren: ${kids.length ? kids.join(", ") : "none"}`
        + (() => { const h = String((rec as any)?.["copy-of"]?.from ?? "").replace(/^sha256:/, ""); if (!h) return ""; const b = ag.worldBlueprints()[h]; return `\nblueprint: a copy of \"${b?.name ?? "?"}\" (${h.slice(0, 12)})`; })();
      let prov = "";
      { const r = await ag.request("inspect", { id }).catch(() => null);
        const t = r?.ok ? Object.entries(r.touched ?? {}) as [string, any][] : [];
        if (t.length) prov = `\nlast changed: ${t.map(([c, v]) => `${c} ${touchWords(v)}`).join("; ")}\n(older: act {verb: "history", args: {id: "${id}"}})`; }
      return text(`${head}\n${describeSchema(schema)}${prov}`);
  },
  edit: async (ag, a) => {
      { const t = namedThings(ag, a, ["id"]); if ("err" in t) return t.err; a = t.args; }
      // a parent named as any thing is named: id, label or unique prefix (thingRef), a shared label refused with candidates
      if (a.set && typeof a.set === "object" && typeof a.set["parent.to"] === "string" && a.set["parent.to"].trim()) {
        const t = namedThings(ag, { "parent.to": a.set["parent.to"] }, ["parent.to"]); if ("err" in t) return t.err; a = { ...a, set: { ...a.set, ...t.args } }; }
      const id = String(a.id ?? "");
      const rec = id === WORLD_ID ? null : ag.foldRecord(id) as any;
      if (!rec && id !== WORLD_ID) return fail(`edit: no placed thing "${id}" here, so nothing was sent (ids are in look() and hierarchy)`);
      // what the plan reads, taken before it awaits the model's box: the write is pinned to it (expect, PROTOCOL §3a), so a change
      // that lands meanwhile is refused as changed, not overwritten (a person's edit pins the same way)
      const wireId = id === WORLD_ID ? id : encId(id);
      const base = ag.componentsOf(wireId);
      const { ops, errors, asks } = id === WORLD_ID
        ? { ...worldEditOps(ag.st, (a.set ?? {}) as Record<string, unknown>, { now: Date.now() }), asks: undefined }
        : editOps(rec, id, (a.set ?? {}) as Record<string, unknown>, { world: foldWorld(ag), objects: (ag.requires ?? []).includes(OBJECT_ROOTS), box: rec.model ? await ag.modelBox(String(rec.model)) : null, videoStates: ag.videoStates });
      const L: string[] = [];
      for (const e of errors) L.push(`refused: ${e}`);
      for (const q of (asks ?? []) as any[]) if (q.kind === 'confirm' || q.options.length) L.push(q.kind === 'choice'
        ? `asks: ${q.prompt} — answer with ${q.options.map((o: any) => `"${q.key}": "${o.v}" (${o.label})`).join(' or ')}`
        : `asks: ${q.prompt} — answer with "${q.key}": "both"`);
      if (!ops.length) return { content: [{ type: "text", text: L.length ? L.join("\n") : "edit: nothing to change" }], isError: errors.length > 0 };
      const req: any = OP.batch(ops);
      const touched = [...new Set(ops.filter((o: any) => (o.verb === "set" || o.verb === "delete") && o.args?.id === wireId && o.args?.component != null)
        .map((o: any) => String(o.args.component)))];
      const pins = pinsOf(wireId, touched, base);
      const r: any = await ag.sendOps(ops, { ...(a.dry ? { dry: true } : {}), ...(a.throughLock ? { throughLock: true } : {}), ...(pins.length ? { expect: pins } : {}) });
      L.push(`${a.dry ? "would send" : "sent"} ${req.verb} ${JSON.stringify(req.args)}`);
      if (r && !r.ok) L.push(refusalText("edit", r));
      else if (r) {
        for (const w of (r.warnings ?? []) as any[]) L.push(`  warning: ${warningText(w)}`);
        for (const nt of (r.notes ?? []) as any[]) if (!nt.placed) L.push(`  note: ${nt.why ?? JSON.stringify(nt)}`);
        if (!a.dry) L.push(`the authority accepted it${r.act != null ? ` (act ${r.act}; undo {act: ${r.act}} takes it back)` : ""}`);
      }
      return { content: [{ type: "text", text: L.join("\n") }], ...(r && !r.ok ? { isError: true } : {}) };
  },
  hierarchy: async (ag, a) => {
      const q = String(a.filter ?? "").trim().toLowerCase();
      // without inspect, the tree is what's in the room: drawn, switched-on things, their perceived components, no lock or
      // hidden badges (perceive.js)
      const ins = ag.inspects();
      const ents = ([...ag.entities.values()] as any[]).filter((e) => ag.seesThing(e.id));
      const kids = new Map<string, string[]>(); const roots: string[] = [];
      for (const e of ents) { const p = ag.mounts.get(e.id)?.to; if (p && ag.entities.has(p) && ag.seesThing(p)) { (kids.get(p) ?? kids.set(p, []).get(p)!).push(e.id); } else roots.push(e.id); }
      const occupants = new Map<string, string[]>();
      for (const [who, m] of ag.mounts) if (!ag.entities.has(who)) (occupants.get(m.to) ?? occupants.set(m.to, []).get(m.to)!).push(who);
      const line = (e: any) => {
        const c = recordComponents(e);
        const comps = Object.keys(c).filter((k) => k !== "lock" && k !== "label" && (ins || perceivedComp(e.id, k))).map((k) => (k === "motion" || k.startsWith("motion:")) ? `${k}(${c[k]?.type ?? "…"})` : k === "socket" ? `socket(${c.socket?.name ?? ""}: ${socketRole(c)})` : k);
        return `[${ag.handle(e.id)}]${c.label ? ` "${c.label}"` : ""} ${[e.model ? modelWord(e.model) : "", ...comps].filter(Boolean).join(" · ") || "empty"}${c.lock && ins ? " · 🔒" : ""}${c.hidden && ins ? " · hidden" : ""}`;
      };
      const hit = (e: any) => !q || [e.id, e.model, e.model ? modelWord(e.model) : "", e?.label ?? "", ...Object.keys(recordComponents(e)).filter((k) => ins || perceivedComp(e.id, k))].join(" ").toLowerCase().includes(q);
      const L: string[] = [];
      const walk = (id: string, depth: number): boolean => {
        const e = ag.entities.get(id) as any; if (!e) return false;
        const subs: string[] = [];
        let any = hit(e);
        for (const r of occupants.get(id) ?? []) if (!q || r.toLowerCase().includes(q)) { subs.push(`${"  ".repeat(depth + 1)}└ 🧍 ${r}`); any = true; }
        const before = L.length;
        for (const k of kids.get(id) ?? []) if (walk(k, depth + 1)) any = true;
        const childLines = L.splice(before);
        if (any) L.push(`${"  ".repeat(depth)}${depth ? "└ " : ""}${line(e)}`, ...subs, ...childLines);
        return any;
      };
      for (const r of roots.sort()) walk(r, 0);
      L.unshift(`[${WORLD_ID}] World — ${describeWorld(ag.st, Date.now())} (inspect @world for its sky, environment, weather, ground, grass)`);
      if (L.length === 1) L.push(q ? `(no placed thing matches "${q}")` : "(nothing placed yet)");
      L.push(`(${ents.length} things${q ? `, filtered` : ""} · inspect {id} for fields · edit {id, set} to change them)`);
      return text(L.join("\n"));
  },
  blueprints: async (ag, a) => {
      // a world's blueprints can carry a whole puzzle: inspection (authority/reads.js find)
      if (!ag.inspects()) return fail("blueprints: a world's blueprints are how its things were made, which takes the inspect permission, which you don't hold here; an owner can give inspect to a role");
      const lib = ag.worldBlueprints();
      const copies: Record<string, string[]> = {};
      const W = foldWorld(ag) as Record<string, any>;
      for (const [id, e] of Object.entries(W)) { const f = e?.["copy-of"]?.from; if (typeof f !== "string") continue;
        const up = e.parent?.to ? W[e.parent.to] : null; if (up?.["copy-of"]?.from === f) continue;
        (copies[f.replace(/^sha256:/, "")] ??= []).push(id); }
      const hashes = Object.keys(lib);
      const want = String(a.hash ?? "").trim().toLowerCase();
      const pick = want ? hashes.filter((h) => h.startsWith(want)) : hashes;
      if (want && pick.length !== 1) return fail(pick.length ? `blueprints: "${want}" matches ${pick.length} (${pick.map((h) => h.slice(0, 12)).join(", ")}) — give more of the hash` : `blueprints: none here starts "${want}"`);
      if (!hashes.length) return text("This world has no blueprints yet. Publish one: act {verb: \"publish\", args: {from: <thing id>, name}} — the thing and everything under it, as one record.");
      return text(pick.map((h) => { const c = copies[h] ?? [];
        return `[${h.slice(0, 12)}] "${lib[h]?.name ?? "?"}" · ${(lib[h] as any)?.parts ?? "?"} part(s)${c.length ? ` · ${c.length} cop${c.length === 1 ? "y" : "ies"}: ${c.slice(0, 8).join(", ")}${c.length > 8 ? ", …" : ""}` : " · no copies placed"}`; }).join("\n")
        + `\n(create {from: "sha256:<hash>", at?} places a copy; act {verb: "publish", args: {from, name}} saves a new one)`);
  },

  world_history: async (ag, a, ctx, name) => {
      const kinds = Array.isArray(a.kinds) && a.kinds.length ? new Set(a.kinds.map(String)) : new Set(["request", "say"]);
      const both = typeof a.before === "number" && typeof a.after === "number";
      const n = Number(a.limit ?? 50);
      const h = await ag.request("history", { limit: Number.isFinite(n) ? Math.min(200, Math.max(1, n)) : 50,
        ...(Array.isArray(a.verbs) && a.verbs.length ? { verbs: a.verbs.map(String) } : {}),
        ...(typeof a.before === "number" && !both ? { before: Math.floor(a.before) } : {}), ...(typeof a.after === "number" ? { after: Math.floor(a.after) } : {}) });
      if (!h?.ok) return refusedBy(h, "world_history");
      const inWindow = (e: any) => !both || e.seq < a.before;
      const rows = (h.entries ?? []).filter((e: any) => kinds.has(e.kind) && inWindow(e));
      const next = both && !(h.next < a.before - 1) ? null : h.next;
      const more = next != null ? `\n… more ${typeof a.after === "number" ? `after #${next} (page with after)` : `before #${next} (page with before)`}` : "";
      const said = [...kinds].join(" / ");
      const floorNote = h.floored && kinds.has("say") ? "\n(speech is arrival-only for you here — says from before you arrived aren't shown without the readChat permission)" : "";
      if (!rows.length) return text(`${Array.isArray(a.verbs) && a.verbs.length ? `no ${said} entries with ${a.verbs.join(" / ")}` : `no ${said} entries`} in this page of the log${more || " — and nothing further that way"}${floorNote}`);
      return text(rows.map((e: any) => historyLine(e.kind === "say" && ag.hidden.isHidden(String(e.actor)) ? { ...e, body: { text: "(blocked by you)" } } : e)).join("\n") + more + floorNote
        + `\n(the world log: ${said}${kinds.size === 2 && kinds.has("request") && kinds.has("say") ? "; kinds: ['change', 'physics'] shows what requests wrote and the physics" : ""}; act {verb: 'history', args: {id}} reads one thing's own acts)`);
  },
  world_debug: async (ag, a, ctx, name) => {
      const WAS: Record<string, string> = { behavior: "script", behaviors: "scripts" }, TAKES = ["limit", "kinds", "script", "scripts"];
      for (const k of Object.keys(a ?? {})) if (!TAKES.includes(k))
        return fail(`world_debug has no argument '${k}'${WAS[k] ? `: ${k} is now ${WAS[k]}` : ""} (it takes ${TAKES.join(", ")}) — nothing ran`);
      const n = Number(a.limit ?? 30);
      const r = await ag.worldDebug({
        limit: Number.isFinite(n) ? Math.min(300, Math.max(1, n)) : 30,
        kinds: Array.isArray(a.kinds) && a.kinds.length ? a.kinds.map(String) : undefined,
        ...(a.script != null ? { script: String(a.script) } : {}),
        ...(a.scripts ? { scripts: true } : {}),
      } as any);
      if (r.failed) return fail("world_debug: the world didn't answer (this body isn't joined, or nothing came back within 8 s), so the flight recorder wasn't read — call again");
      const status = (r as any).status ? `status: ${(r as any).status}\n` : "";
      if (!r.events.length) return text(status || "flight recorder is empty — nothing has bounced recently");
      const lines = r.events.map((e: any) => {
        const { ts, kind, line, ...rest } = e;
        const when = ts ? new Date(ts).toISOString() + " " : "";
        return `${when}[${kind}] ${line ?? JSON.stringify(rest)}`;
      });
      return text(status + lines.join("\n"));

  },
  whois: async (ag, a, ctx, name) => {
      const q = String(a.name ?? "").trim();
      if (!q) return fail('whois needs a name, so nothing was looked up: whois {name: "<a name>"}');
      const w: any = await ag.request("whois", { name: q });
      if (!w?.ok) return refusedBy(w, "whois");
      if (!w.people?.length) return text(w.note ?? `nobody called "${q}" here`);
      return text(w.people.map((p: any) => `${p.name} — ${p.id}: ${typeof p.declares === "string" ? `declares ${p.declares}, ` : ""}${p.guest ? "a guest, " : p.imported ? "an imported name, " : ""}${p.role} here${p.here ? ", here now" : ", not here"}${p.banned ? ", BANNED" : ""}`).join("\n"));
  },
};


const LEGACY: Record<string, ToolHandler> = { pose: HANDLERS.pose, animate: HANDLERS.animate };
delete HANDLERS.pose; delete HANDLERS.animate;
// one edit at a time: a host may send several in one turn, and each is planned from what the one before it left
{ const edit = HANDLERS.edit!, last = new WeakMap<WorldAgent, Promise<unknown>>();
  HANDLERS.edit = (ag, ...rest) => { const r = Promise.resolve(last.get(ag)).then(() => edit(ag, ...rest)); last.set(ag, r.catch(() => null)); return r; }; }
const ANIM_POSES = new Set([WINGS_FOLDED]);
const CLIP_READERS = new Map<string, PoseClips>();
async function clipLength(base: string, clip: string): Promise<number | null> {
  try { let r = CLIP_READERS.get(base); if (!r) CLIP_READERS.set(base, (r = new PoseClips(base))); const a: any = await r.load(clip);
    const d = Number(a?.duration ?? a?.clip?.duration); return Number.isFinite(d) && d > 0 ? d : null; } catch { return null; }
}
const ANIM_CLIP: Record<string, string> = { stand: "idle" };
function animFrom(_ag: any, _name: string): "avatar" | "world" | "builtin" { return "builtin"; }
const MODES = ["once", "loop", "hold"];
const playing = (name: string, mode: string, extra = "", from?: string) => text(`${JSON.stringify({ playing: name, mode, ...(from ? { from } : {}) })}${extra ? ` — ${extra}` : ""}`);
function frameOf(tracks: Record<string, { t: number; q: number[] }[]>, at: number | null) {
  const out: Record<string, number[]> = {};
  for (const [bone, keys] of Object.entries(tracks)) { const ks = [...keys].sort((x, y) => x.t - y.t); const pick = at == null ? ks.at(-1) : ks.filter((k) => k.t <= at).at(-1) ?? ks[0]; if (pick) out[bone] = pick.q; }
  return out;
}
HANDLERS.anim = async (ag, a, ctx, name) => {
  const mode0 = a.mode == null ? null : String(a.mode);
  if (mode0 != null && !MODES.includes(mode0)) return { content: [{ type: "text", text: `anim: mode is once, loop or hold (got ${JSON.stringify(a.mode)})` }], isError: true };
  const at = a.at == null ? null : Number(a.at);
  if (at != null && !(Number.isFinite(at) && at >= 0)) return { content: [{ type: "text", text: "anim: at is seconds into the anim (0 or more)" }], isError: true };
  const forms = ["name", "joints", "tracks", "stop", "ragdoll"].filter((k) => a[k] != null && a[k] !== false);
  if (a.name != null && (a.joints != null || a.tracks != null)) return { content: [{ type: "text", text: "anim: a name OR live keys (joints, or tracks), not both — a named anim plays as it is; nothing was guessed and nothing played" }], isError: true };
  if (forms.length > 1) return { content: [{ type: "text", text: `anim: one of name, joints, tracks, stop or ragdoll at a time (got ${forms.join(", ")})` }], isError: true };
  if (a.name != null) {
    const n = String(a.name);
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(n)) return { content: [{ type: "text", text: `anim: "${n}" isn't an anim name (letters, digits, - and _)` }], isError: true };
    if (isReservedAnimName(n)) return { content: [{ type: "text", text: `anim: "${n}" is reserved — it names every ad-libbed anim (joints, tracks), so no anim can be called it; stop: "${n}" stops those` }], isError: true };
    if (a.target) return { content: [{ type: "text", text: "anim {name} plays on your own body; to animate someone else, send joints or tracks (they decide)" }], isError: true };
  }
  const declaredBefore = ag.modeTracker?.declared;
  if (a.bodyMode != null) { if (!isBodyMode(a.bodyMode)) return { content: [{ type: "text", text: `anim: bodyMode is ${BODY_MODES.join(" | ")} (got ${JSON.stringify(a.bodyMode)})` }], isError: true };
    if (a.target) return { content: [{ type: "text", text: "anim {bodyMode} declares your own body's mode" }], isError: true };
    ag.bodyMode = String(a.bodyMode);
    if (a.name == null && a.joints == null && a.tracks == null && (a.stop == null || a.stop === false) && a.ragdoll !== true && !ag.target && ag.clip !== "ragdoll" && !ag.anims.some((x: any) => x.kind === "clip")) { const rest = ag.restClip(ag.bodyModeNow()); if (rest) ag.clip = rest; }
    const seated = ag.myOccupancy ? `; you're still on ${ag.socketName?.(ag.myOccupancy.to) ?? "your seat"}, and rest in its anim — vacate to get off` : "";
    if (a.name == null && a.joints == null && a.tracks == null && (a.stop == null || a.stop === false) && a.ragdoll !== true) return text(`${JSON.stringify({ bodyMode: String(a.bodyMode) })} — declared, for looks: it holds until a real transition (water, a take-off, a fall, a landing) or your next declaration, and grants nothing${seated}`); }
  if (a.stop != null && a.stop !== false) {
    if (a.target) return LEGACY.pose(ag, { clear: true, target: a.target }, ctx, "pose");
    const which = a.stop === true ? null : String(a.stop);
    if (which === WINGS_FOLDED && ag.wingsFolded && !ag.anims.some((x: any) => x.name === WINGS_FOLDED)) return act(await ag.foldWings(false));
    const stopped: string[] = await ag.stopAnims(which);
    const left = ag.anims.map((x: any) => x.name);
    if (which != null && !stopped.length) return text(`not playing "${which}" — nothing stopped (playing: ${left.join(", ") || "nothing"})`);
    const mode = ag.bodyModeNow();
    return text(ag.withFoldRelease(`${stopped.length ? `stopped ${stopped.join(", ")}` : "nothing was playing; released any held pose"}${which == null ? ` — resting as ${mode} (${ag.clip}); body-mode ${mode} is unchanged` : left.length ? ` — still playing ${left.join(", ")}` : ""}`));
  }
  if (a.ragdoll === true) { if (!a.target) ag.animEnded("knocked over"); return LEGACY.pose(ag, { ragdoll: true, ...(a.target ? { target: a.target } : {}) }, ctx, "pose"); }
  if (a.joints != null && typeof a.joints === "object" && !Object.keys(a.joints).length) return LEGACY.pose(ag, { ...(a.target ? { target: a.target } : {}) }, ctx, "pose");
  if (a.joints != null || a.bones != null) {
    const r: any = await LEGACY.pose(ag, { bones: a.joints ?? a.bones, ...(a.replace != null ? { replace: a.replace } : {}), ...(a.hold != null ? { hold: a.hold } : {}), ...(a.target ? { target: a.target } : {}) }, ctx, "pose");
    if (!a.target && !r.isError && ag.heldPose) { ag.animBegan({ name: "live", mode: "hold", kind: "live" }); r.content[0] = { ...r.content[0], text: `${JSON.stringify({ playing: "live", mode: "hold" })} — ${r.content[0].text}` }; }
    return r;
  }
  if (a.tracks != null) {
    const mode = mode0 ?? "once";
    if (mode === "hold") {
      if (a.target) return { content: [{ type: "text", text: "anim {tracks, mode: hold} holds on your own body; send joints to hold a frame on someone else" }], isError: true };
      const v = validateTracks(a.tracks); if (!v.accepted.length) return LEGACY.animate(ag, { tracks: a.tracks, dur: a.dur }, ctx, "animate");
      ag.setPose(frameOf(v.tracks, at), !!a.hold); ag.animBegan({ name: "live", mode: "hold", kind: "live" });
      const note = poseReport(v);
      return playing("live", "hold", `holding ${at == null ? "the last key" : `each bone's key at or before ${at} s (else its first), not a blend between keys,`} of ${v.accepted.length} bone(s)${note ? `. ${note}` : ""}`);
    }
    if (!a.target && mode === "loop" && ag.anims.some((x: any) => x.kind === "track") && validateTracks(a.tracks).accepted.length && Number(a.dur) > 0 && Number.isFinite(Number(a.dur))) ag.endTrackLoop("replaced");
    const r: any = await LEGACY.animate(ag, { tracks: a.tracks, dur: a.dur, loop: mode === "loop", ...(a.replace != null ? { replace: a.replace } : {}), ...(a.target ? { target: a.target } : {}) }, ctx, "animate");
    if (!r.isError && !a.target && mode === "loop") ag.animBegan({ name: "live", mode: "loop", kind: "track" });
    if (!r.isError) r.content[0] = { ...r.content[0], text: `${JSON.stringify({ playing: "live", mode })} — ${r.content[0].text}` };
    return r;
  }
  if (a.name != null) {
    const n = String(a.name);
    const bt = await bodyTagsFor(ag.httpBase, ag.avatar).catch(() => null);
    if (bt && !bt.ok) {
      ag.modeTracker?.declare(declaredBefore ?? null);
      return {
        content: [{ type: "text", text: JSON.stringify({ ok: false, applied: false, code: "unverified", clip: n, available: [] }) }],
        isError: true,
      };
    }
    if (bt?.ok && !bt.fromVrm) {
      const slotMap = bt.clips ?? {};
      const hasCreatorClip = Object.hasOwn(slotMap, n);
      if (!hasCreatorClip) {
        const available = Object.keys(slotMap);
        if (LOCOMOTION_SLOTS.has(n)) {
          return {
            content: [{ type: "text", text: JSON.stringify({ ok: true, applied: false, clip: "none", requested: n, available }) }],
          };
        }
        ag.modeTracker?.declare(declaredBefore ?? null);
        return {
          content: [{ type: "text", text: JSON.stringify({ ok: false, applied: false, code: "unsupported", clip: n, available }) }],
          isError: true,
        };
      }
    }
    const from = animFrom(ag, n);
    if (ANIM_POSES.has(n)) { const t = await ag.foldWings(true); if (!t.ok) { ag.modeTracker?.declare(declaredBefore ?? null); return fail(t.text); } if (ag.wingsFolded) ag.animBegan({ name: n, mode: "hold", kind: "pose" }); return playing(n, "hold", t.text, from); }
    const mode = (mode0 ?? ANIM_MODES[n] ?? "once") as "once" | "loop" | "hold";
    if (mode === "once") { ag.playOnce(n); return playing(n, "once", `everyone sees it${ag.anim ? `, over ${ag.anim.name}, which goes on` : ""}`, from); }
    const clip = ANIM_CLIP[n] ?? n;
    let holdAt: number | null = null, holdWords = "";
    if (mode === "hold") { if (at != null) { holdAt = at; holdWords = `${at} s`; } else { const d = await clipLength(ag.httpBase, clip); holdAt = d ? Math.max(0, d - 1 / 60) : 0; holdWords = d ? "its last frame" : "its first frame (its length isn't known here)"; } }
    ag.setPosture(clip);
    if (ag.pendingVacate) await ag.pendingVacate;
    ag.animBegan({ name: n, mode, kind: "clip", clip, ...(ANIM_BODY[n] ? { bodyMode: ANIM_BODY[n] } : {}) }, holdAt);
    return playing(n, mode, `${mode === "loop" ? "until something else happens (another anim, a move, anim {stop}, being knocked over)" : `frozen at ${holdWords}, until something else happens`}${ANIM_BODY[n] ? `; body-mode ${ANIM_BODY[n]}` : ""}`, from);
  }
  if (a.joints == null && a.tracks == null) return LEGACY.pose(ag, {}, ctx, "pose");
  return text("anim: name, joints, tracks, stop or ragdoll");
};

{
  const declared = new Set(TOOLS.map((t) => t.name));
  for (const n of declared) if (!HANDLERS[n]) throw new Error(`[tools] "${n}" is advertised but has no handler`);
  for (const n of Object.keys(HANDLERS)) if (!declared.has(n)) throw new Error(`[tools] "${n}" has a handler but no schema row`);
}

function describeCheck(what: string, r: any, named: number, id?: string, collide?: string, none?: string | null, hiddenModel: false | "live" | "unmet" = false): string {
  const L: string[] = [];
  if (none) r = { ...r, warnings: (r.warnings ?? []).filter((w: any) => w.kind !== "solid") };
  if (collide === "exact" || collide === "box") {
    r = { ...r, walkIn: { ...r.walkIn, roomScale: collide === "exact" }, warnings: (r.warnings ?? []).filter((w: any) => w.kind !== "solid") };
    if (collide === "box") r.warnings.unshift({ kind: "solid", message: `it was spawned with collider.shape "box", so it is one solid box: nobody can go inside — what follows is what it would be with collider.shape "mesh" (edit {id, set: {"collider.shape": "mesh"}})` });
  }
  const floors = (r.levels ?? []).map((l: any) => `${l.y}m (${l.reachable}m² of ${l.area}m² reachable)`).join(", ");
  L.push(`${what}: ${none ? `no collider of its own (${none}); as a model, ${r.walkIn?.roomScale ? "walk-in" : "under the walk-in size"}` : r.walkIn?.roomScale ? "walk-in" : collide === "box" ? "SOLID — spawned as a box" : "SOLID — under the walk-in size"}; ${(r.levels ?? []).length} floor${(r.levels ?? []).length === 1 ? "" : "s"}${floors ? `: ${floors}` : ""}`
    + `${r.perf ? `; rendering ${r.perf.rank} (${r.perf.tris} triangles, ${r.perf.draws} draw calls)` : ""}.`);
  const cost = hiddenModel ? "; it isn't drawn either (a structure's anchor is hidden under the structure), so its rendering cost doesn't count" : "; its rendering cost still counts";
  if (r.warnings?.length) { L.push(none ? `Problems in the model alone (it has no collider of its own, so bodies meet none of its floors or walls${r.warnings.some((w: any) => w.kind === "perf") ? cost : ""}):` : "Problems:"); for (const w of r.warnings) L.push(`  - ${w.message}`); }
  else if (none) L.push((r.levels ?? []).length ? "No problems found in the model alone; bodies meet none of its floors or walls (it has no collider of its own)." : "No problems found, and no floor for the check to walk.");
  else L.push((r.levels ?? []).length ? "No problems found: every floor under its roof can be reached from outside." : "No problems found, and no floor for the check to walk.");
  const s = r.suggested ?? {};
  const parts = [
    ...(s.rooms ?? []).map((x: any) => `${x.id} (a room, floor ${x.min[1]}m, ${x.area}m²)`),
    ...(s.doors ?? []).map((x: any) => `${x.id} (${x.between.join(" ↔ ")}, ~${x.width}m wide, at ${x.at.join(", ")})`),
    ...(s.stairs ?? []).map((x: any) => `${x.id} (a stair, ${x.between.join(" ↔ ")})`),
  ];
  if (parts.length && hiddenModel === "live") L.push(`Rooms in its hidden model: ${parts.join("; ")} — the model's, not the structure's: the structure's own rooms are where bodies walk (look names them), so name places there.`);
  else if (parts.length && hiddenModel) L.push(`Rooms in its hidden model: ${parts.join("; ")} — the model's, not the structure's; and the structure has no rooms for bodies while ${none}.`);
  else if (parts.length) {
    L.push(`Suggested places, read from the geometry${named ? ` (it already has ${named} named)` : ""}: ${parts.join("; ")}.`);
    L.push(`To name them, rename the keys and send: act {verb: "set", args: {id: "${id ?? "<thing>"}", component: "places", value: ${JSON.stringify(s.places)}, merge: true}}`
      + ` — merge: true keeps the places it already has — or stand in each and use name_place.`);
  }
  return L.join("\n");
}

/** Old tool names that FOLDED into a general tool's mode: an old name runs nothing and is refused naming the call that
 *  does it now (for one release; test/mcpl/look-test.ts holds the list). Not an alias: the arguments changed shape, so
 *  running the new tool on the old args would do the wrong thing quietly. */
export const TOOL_FOLDS: Record<string, string> = {
  take_off: 'move {mode: "fly"}', climb_to: 'move {mode: "fly", altitude}', glide_to: 'move {mode: "fly", to: [x, z]}', land_at: 'act {verb: "land", args: {to: [x, z]}}',
  rehearse_down: "no tool: a bench calls the agent's flightBodyDown directly", rehearse_recover: "no tool: a bench calls the agent's flightBodyRecovered directly",
  fold_wings: 'anim {name: "wings-folded"}', unfold_wings: 'anim {stop: "wings-folded"}', flight_status: "body_state (its flight field)",
  clear_pose: "anim {stop: true, target?}", clear_reach: "reach {release: true, limb?}",
  ragdoll: 'anim {ragdoll: true, target?} (a body going limp); to push someone: act {verb: "shove", args: {target, strength?}}', library_sheet: "library {kind, page?}", library_preview: "library {preview}", list_library: "library {query}",
  light: 'create {components: {light: {…}}, at?} (edit {id, set: {"light.intensity": …}} updates one; main\'s keep: true is the light component\'s important: true (create {components: {light: {important: true}}} or edit {id, set: {"light.important": true}}))', remove: 'act {verb: "delete", args: {id}}',
  blueprint_place: 'create {from: "sha256:<hash>", at?}', kick: 'act {verb: "kick", args: {who, reason?}}', ban: 'act {verb: "ban", args: {who, days?, reason?, global?}}',
  unban: 'act {verb: "unban", args: {who, global?}}', list_bans: 'act {verb: "bans", args: {global?}}',
  world_access: 'the world\'s own components on @world: worlds shows each world\'s access mode; owners change it with act {verb: "set", args: {id: "@world", component: "access" | "roles:<id>", value}} (a timed grant: value {role, for: "2h"})',
};
/** Tools renamed whose old word could now mean something else: refused by the call's shape, never run (one release; spec/REGISTRY-CHANGELOG.md). */
export const TOOL_RENAMED: Record<string, (a: Record<string, any>) => string> = {
  attach: (a) => a?.id != null
    ? 'attach doesn\'t put a thing into a socket, so nothing ran: did you mean put? (act {verb: "put", args: {id, to, socket?}}, while you hold it)'
    : "attach is occupy now, so nothing ran: did you mean occupy? (occupy {to, socket?} gets your body on; a held thing goes into a socket with act {verb: \"put\", args: {id, to, socket?}})",
  detach: () => "detach is vacate now, so nothing ran: did you mean vacate? (vacate {escape?} gets you off)",
};
/** Tools that left with what they did, and why: refused with a pointer, never "no such tool". */
export const TOOL_REMOVED: Record<string, string> = {
  world_verb: "act {verb, args} sends a verb to the world's authority (help lists them); an old verb is refused with the call that does it now",
  whisper: "world chat has no private channel (the maintainers' speech ruling: speech is logged, whisper stays disabled); say speaks aloud to everyone here",
};
/** A timed grant's duration (the old world_access `for: "2h"`): each set of @world roles:<id> carrying `for` gets
 *  until = the server's now + it, in place. A refusal's words, or null. */
export function grantsFor(ag: { serverNow(): number }, verb: string, args: Record<string, any>): string | null {
  const sets = verb === "set" ? [args] : verb === "batch" && Array.isArray(args.requests) ? args.requests.filter((o: any) => o?.verb === "set").map((o: any) => o.args ?? {}) : [];
  for (const s of sets) {
    const v = s?.value;
    if (s?.id !== "@world" || !/^roles:/.test(String(s.component ?? "")) || !v || typeof v !== "object" || Array.isArray(v) || !Object.hasOwn(v, "for")) continue;
    if (Object.hasOwn(v, "until")) return `not sent: ${s.component} has both for and until; give one (for: "2h" ends it two hours from now)`;
    const ms = durationMs(v.for);
    if (ms == null) return `not sent: ${s.component}.for wants a duration like "30m", "2h", "1d" or "1w", up to a year (got ${JSON.stringify(v.for)}); or until, a time in epoch milliseconds`;
    const { for: _f, ...rest } = v; s.value = { ...rest, until: Math.round(ag.serverNow()) + ms };
  }
  return null;
}
export function resolveTool(name: string): { name: string } | null {
  return HANDLERS[name] ? { name } : null;
}
const edits = (x: string, y: string) => { const d: number[][] = Array.from({ length: x.length + 1 }, (_, i) => [i, ...Array(y.length).fill(0)]); for (let j = 1; j <= y.length; j++) d[0][j] = j;
  for (let i = 1; i <= x.length; i++) for (let j = 1; j <= y.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1)); return d[x.length][y.length]; };
const NEAREST_MAX = 64;
const HINT_FOR: Record<string, string> = { spawn: "create" };
const NEVER_HINTED = new Set(["respawn"]);
export const nearestTool = (name: string): readonly [string, number] | undefined => Object.hasOwn(HINT_FOR, name.toLowerCase()) ? [HINT_FOR[name.toLowerCase()], 0] as const : name.length > NEAREST_MAX ? undefined
  : Object.keys(HANDLERS).filter((n) => !NEVER_HINTED.has(n)).map((n) => [n, edits(name, n)] as const).sort((p, q) => p[1] - q[1])[0];
export async function handleTool(ctx: ToolCtx, name: string, a: Record<string, any>) {
  const r = resolveTool(name);
  if (!r && TOOL_FOLDS[name]) return { content: [{ type: "text", text: `${name} folded into a general tool: ${TOOL_FOLDS[name]} — nothing ran` }], isError: true };
  if (!r && TOOL_RENAMED[name]) return { content: [{ type: "text", text: TOOL_RENAMED[name](a) }], isError: true };
  if (!r && TOOL_REMOVED[name]) return { content: [{ type: "text", text: `${name} was removed: ${TOOL_REMOVED[name]} — nothing ran` }], isError: true };
  if (!r) { const near = nearestTool(name); return { content: [{ type: "text", text: `there's no tool named "${name.length > NEAREST_MAX ? `${name.slice(0, NEAREST_MAX)}…` : name}" on this server, so nothing ran${near && near[1] <= 4 ? ` (did you mean ${near[0]}?)` : ""}; your tool list has the ones it serves` }], isError: true }; }
  let out: Record<string, unknown>;
  try { out = await HANDLERS[r.name](ctx.agent, a, ctx, r.name); }
  catch (e) {
    console.error(`[mcpl] ${r.name} threw:`, e);
    const why = e instanceof Error ? e.message : String(e);
    out = fail(why || `${r.name} failed, and its error gave no reason${e instanceof Error ? ` (${e.name})` : ""}`);
  }
  return out;
}
