// eyeglow — a world's glow in a PC headset. The eye pass itself is untouched: three draws the scene for the eyes as it does with
// no glow, into its own half-float picture, and the glow is made from that picture and laid over it in the output pass, before
// the tone curve (deband.js hands that pass over). So glow coming or going compiles no material of the world's, and the panels
// keep their colours (panelmark.js): they neither glow nor are glowed over. The other post effects stay off in a headset.
//
// Both eyes share that picture, side by side. A plain blur would carry a lamp at the edge of one eye's view into the other eye,
// where nothing is: so no tap leaves its own eye (WebXR-JP's three-vr-posteffects does the same). Three's kernels
// and Godot's levels, as on the desktop, drawn smaller (EyeBloom.setSize).
//
// Who gets it: a WebGL session (a WebGPU one draws each eye to a layer of its own, behind Chrome flags today) whose graphics
// card is a PC's (xr/pcheadset.js). And only once the session has earned it: a frame dropped in a headset makes people ill, so
// glow waits until the plain picture has held the headset's rate for a few seconds, eases in, and if the session then falls
// short of the rate it goes for the rest of that session (eyeglow-standing.js, called by the governor: the first thing it sheds there).
// ?xrglow=1 skips the card and the wait (a test, an emulator), ?xrglow=0 keeps it off.
import { THREE, renderer } from '../core.js';
import { CONFIG, tee } from '../base.js';
import { settings } from '../settings.js';
import { pcHeadset, gpuName } from '../xr/pcheadset.js';
import { screenWhite } from './tonemap.js';
import { keepPanels } from './panelmark.js';
import { deband, setEyeOutput } from './deband.js';
import { GLOW_LEVELS, glowUniforms, tuneGlow, glowHighPass, glowOver } from './glow.js';
import { warm, P_AMBIENT } from './warmqueue.js';
import { EARN_S, fresh, eyeSession, setEyeSession } from './eyeglow-standing.js';
import { texture, uv, screenUV, uniform, step, mix, clamp, vec2 } from 'three/tsl';
import BloomNode from 'three/addons/tsl/display/BloomNode.js';

const EASE_S = 1;   // how long it takes to come in
const FORCE = CONFIG.params.get('xrglow');

// where the right eye's half begins, 0..1 of the picture's width (1: one view)
const uSplit = uniform(0.5);
/** `at` held inside the eye the fragment is in, half a texel (`px`: the read texture's 1 / size) from its edges. */
const inEye = (at, px) => {
  const right = step(uSplit, uv().x), half = px.x.mul(0.5);
  return vec2(clamp(at.x, mix(0, uSplit, right).add(half), mix(uSplit, 1, right).sub(half)), at.y);
};
class EyeBloom extends BloomNode {
  _getSeparableBlurMaterial(shared, radius) {
    const m = super._getSeparableBlurMaterial(shared, radius), t = m.colorTexture, read = t.sample.bind(t);
    t.sample = (at) => read(inEye(at, m.invSize));   // three's blur asks for every tap through this
    return m;
  }
  setup(builder) {
    if (this._px) return this.getTextureNode();   // once: three's setup adds its blur materials again each time
    // each level is laid over the others at half size, a bilinear read across the seam in the small ones
    this._px = this._renderTargetsVertical.map((rt, k) => { const px = uniform(new THREE.Vector2()), n = `_textureNodeBlur${k}`; this[n] = this[n].sample(inEye(uv(), px)); return px; });
    return super.setup(builder);
  }
  /** Every level a whole number of texels an eye, so no texel straddles the seam. The bright parts are taken at half size, as the
   *  desktop's; the blur starts at the first level Godot's weights use (glow.js GLOW_LEVELS: 1/4 size) and stops at the last,
   *  and the levels are put together at 1/4 size: the desktop's way cost two eyes 3.2 ms a frame, a third of a 90 Hz one. */
  setSize(w, h) {
    const eyes = Math.round(1 / uSplit.value), size = (k) => [Math.max(1, Math.floor(w / eyes) >> (k + 1)) * eyes, Math.max(1, h >> (k + 1))];
    this._renderTargetBright.setSize(...size(0));
    for (const k of LEVELS) { const [x, y] = size(k); this._renderTargetsHorizontal[k].setSize(x, y); this._renderTargetsVertical[k].setSize(x, y); this._separableBlurMaterials[k].invSize.value.set(1 / x, 1 / y); this._px[k].value.set(1 / x, 1 / y); }
    this._renderTargetsHorizontal[0].setSize(...size(LEVELS[0]));   // three composites into this one
  }
  draw(r) {
    if (!_quad) { _quad = new THREE.QuadMesh(); _quad.name = 'Eye glow pass'; }
    this.setSize(r.getDrawingBufferSize(_size).width, _size.height);
    const was = THREE.RendererUtils.resetRendererState(r), pass = (material, target) => { r.setRenderTarget(target); _quad.material = material; _quad.render(r); };
    try {
      pass(this._highPassFilterMaterial, this._renderTargetBright);
      let from = this._renderTargetBright;
      for (const k of LEVELS) {
        const m = this._separableBlurMaterials[k], across = this._renderTargetsHorizontal[k], down = this._renderTargetsVertical[k];
        m.colorTexture.value = from.texture; m.direction.value.set(1, 0); pass(m, across);
        m.colorTexture.value = across.texture; m.direction.value.set(0, 1); pass(m, down);
        from = down;
      }
      pass(this._compositeMaterial, this._renderTargetsHorizontal[0]);
    } finally { THREE.RendererUtils.restoreRendererState(r, was); }
  }
}
const LEVELS = GLOW_LEVELS.flatMap((v, k) => (v > 0 ? [k] : []));
const _size = new THREE.Vector2(); let _quad = null;

let built = null, armed = false, failed = null, forSession = null;

// what the passes read until there is an eye picture: the same kind of texture, so their programs can be made before a frame
const blank = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
function build() {
  const u = glowUniforms(), raw = texture(blank.texture), px = uniform(new THREE.Vector2());
  const cover = (t) => t.a.oneMinus().mul(0.5).clamp(0, 1);   // a panel's share of the pixel (panelmark.js)
  const glow = new EyeBloom(raw, 1, 0, 1);
  glow.updateBeforeType = THREE.NodeUpdateType.NONE;   // drawn by eyeOutput below (draw), before the pass that reads it
  glow.highPassFn = glowHighPass(u, (input) => input.rgb.mul(u.exp).mul(cover(input).oneMinus()));
  const g = glow.getTextureNode().sample(inEye(uv(), px)), mat = new THREE.NodeMaterial(), curve = renderer.toneMapping;
  mat.name = 'eye glow';
  const seen = raw.sample(screenUV);
  mat.fragmentNode = deband(keepPanels(seen, curve, renderer.outputColorSpace, glowOver(seen.rgb, g.rgb, u)));
  const quad = new THREE.QuadMesh(mat); quad.name = 'Eye glow';
  return { u, raw, px, glow, quad, curve, space: renderer.outputColorSpace };
}
function teardown() { const b = built; built = null; if (!b) return; b.glow.dispose(); b.quad.material.dispose(); }
function fail(e) { failed = String(e?.message ?? e).slice(0, 300); tee(`[xr] glow failed, the headset is drawn plain for this page: ${failed}`); teardown(); }

const viewer = () => (settings.effective('post.enabled') ? settings.effective('post.glow') / 100 : 0);
let hardware = null;
const onPc = () => (hardware ??= pcHeadset({ ua: navigator.userAgent, gpu: gpuName(renderer.backend?.gl) }));

/** Why the eyes get no glow now, or null. `G` the world's glow (glow.js glowOf). */
function whyNot(G, session) {
  if (!G.enabled || !(G.intensity > 0)) return 'no glow asked: the world\'s environment';
  if (!(viewer() > 0)) return 'off: this viewer\'s glow';
  if (failed) return `failed: ${failed}`;
  if (FORCE === '0') return 'off: ?xrglow=0';
  if (!renderer.backend?.isWebGLBackend) return 'a WebGPU session: each eye is a layer of its own';
  if (FORCE !== '1' && !onPc().pc) return onPc().why;
  if (session.shed) return 'off for this session: it was dropping frames';
  return null;
}

// Every pass's program, one a frame (the warm queue's pace) through three's polling compile, before the first eye frame that
// needs one: made in the frame, they would drop it. A session that starts in a glowing world does this under the entry
// curtain (render.js). The last quad first: three makes the glow's own materials while it builds that one.
async function warmPasses(b, mine) {
  mine.warming = true;
  const compile = (quad) => warm('eye glow', async () => {
    if (built !== b) return;
    const rt = renderer.getRenderTarget(); let p;
    renderer.setRenderTarget(b.glow._renderTargetBright); try { p = renderer.compileAsync(quad, quad.camera); } finally { renderer.setRenderTarget(rt); }
    await p;
  }, { p: P_AMBIENT });
  await compile(b.quad);
  for (const m of [b.glow._highPassFilterMaterial, ...LEVELS.map((k) => b.glow._separableBlurMaterials[k]), b.glow._compositeMaterial]) if (m) await compile(new THREE.QuadMesh(m));
  mine.warming = false; mine.warmed = built === b;
}

let why = 'not in a headset', drawn = 0, world = null;
/** The eye pass with glow (post.js postPass, while a session presents), or null for the plain one. */
export function eyeGlowPass(scene, camera, G) {
  const live = renderer.xr.getSession?.() ?? null;
  let session = eyeSession();
  if (!session || live !== forSession) { session = setEyeSession({ ...fresh(), forced: FORCE === '1' }); forSession = live; }
  why = whyNot(G, session); world = G;
  if (why !== null) { if (!G.enabled) { teardown(); session.warmed = false; } session.since = 0; return null; }
  if (built && (built.curve !== renderer.toneMapping || built.space !== renderer.outputColorSpace)) { teardown(); session.warmed = false; }
  if (!built) { built = build(); session.warmed = false; }
  if (!session.warmed) { if (!session.warming) void warmPasses(built, session); why = 'its shaders are compiling'; return null; }
  if (FORCE !== '1' && session.smooth < EARN_S) { why = `waiting for ${EARN_S} s of full rate (${session.smooth})`; return null; }
  return () => { armed = true; try { renderer.render(scene, camera); } finally { armed = false; } };
}

/** No session presents: its passes' targets go (post.js postPass). */
export function dropEyeGlow() { if (built) teardown(); setEyeSession(null); forSession = null; why = 'not in a headset'; }

/** three's output pass for the eyes, with the glow laid over (deband.js calls it for every output pass; false: not ours). */
function eyeOutput(r, rt) {
  if (!armed || rt.texture.isArrayTexture || rt.multiview) return false;
  armed = false;   // the glow's own passes come back through here
  const target = r.getRenderTarget();
  try {
    const b = built, session = eyeSession(), cams = r.xr.getCamera().cameras;
    b.raw.value = rt.texture;
    uSplit.value = cams.length === 2 && cams[1].viewport?.x > 0 && cams[1].viewport.z > 0 ? cams[1].viewport.x / rt.width : 1;
    const now = performance.now(); session.since ||= now;
    const ease = FORCE === '1' ? 1 : Math.min(1, (now - session.since) / 1000 / EASE_S);
    b.u.exp.value = r.toneMapping === THREE.NoToneMapping ? 1 : Math.max(r.toneMappingExposure ?? 1, 1e-4); b.u.white.value = screenWhite(r.toneMapping);
    tuneGlow(b.glow, b.u, world, viewer() * ease);
    b.glow.draw(r);
    b.px.value.set(1 / b.glow._renderTargetsHorizontal[0].width, 1 / b.glow._renderTargetsHorizontal[0].height);
    const clear = r.autoClear, xr = r.xr.enabled;   // as three's own _renderOutput, whose quad this stands in for
    r.autoClear = false; r.xr.enabled = false;
    try { r._renderOutputLayers(b.quad, rt); } finally { r.autoClear = clear; r.xr.enabled = xr; }
    drawn++;
    return true;
  } catch (e) { r.setRenderTarget(target); fail(e); return false; }
}
setEyeOutput(eyeOutput);

export const eyeGlowDebug = () => ({ why, drawn, hardware, session: eyeSession() && { ...eyeSession() }, split: uSplit.value, failed,
  size: built ? [built.glow._renderTargetBright.width, built.glow._renderTargetBright.height] : null });
