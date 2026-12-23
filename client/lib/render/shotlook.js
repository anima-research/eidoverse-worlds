// shotlook — what an agent's screenshot may ask of the renderer's look (render/net_capture.js setScreenshotLook): a quality tier held
// for one picture, and a note on how the picture was drawn, read from what was built (post.js postDebug, gi.js giDebug), not
// from the dials (shared/shotframe.js cleanRender, shotRenderLine).
import { renderer } from '../core.js';
import { settings } from '../settings.js';
import { state } from '../state.js';
import { postDebug } from './post.js';
import { giDebug } from './gi.js';

/** What a quality holds: the look a tier sets that changes live (post effects, anti-aliasing, debanding, shadows). The sky, grass
 *  and model detail stay the renderer's; a setting that needs a reload (MSAA, the lamp count) is never held (settings.hold); GI
 *  has no tiers yet (off on every one), so holding it would only take a baked grid away. */
export const SHOT_LOOK = ['post.enabled', 'post.glow', 'post.ao', 'post.ssil', 'post.ssr', 'post.autoExposure', 'render.screenSpaceAA', 'render.debanding',
  'render.mirrors', 'shadows.enabled', 'shadows.sunResolution', 'shadows.casters', 'shadows.spotResolution', 'shadows.groundCue'];

/** Hold `quality`'s values of SHOT_LOOK over the renderer's own for at most `ms`; returns the release. */
export const holdLook = (quality, ms) => settings.hold(Object.fromEntries(SHOT_LOOK.map((id) => [id, settings.onTier(id, quality)])), { label: quality, ms });

/** How this picture was drawn: the quality in force (the newest hold's, else the renderer's own), asked only when that hold is
 *  this picture's own (`mine`: its release), the passes the post pipeline built and drew, MSAA as drawn (none under TAA: post.js
 *  draws its scene pass unsampled), shadows, GI as drawn, and what the world asks for. */
export function lookInfo(asked, mine = null) {
  const d = postDebug(), g = giDebug(), es = state.st?.entities ?? {};
  let giVolumes = 0; for (const id in es) if (es[id]?.['gi-volume'] !== undefined) giVolumes++;
  const drawn = d.active && !d.failed ? String(d.passes ?? '').split('+').filter(Boolean) : [];
  return { quality: settings.held() ?? settings.tier(), own: settings.tier(), asked: !!asked && !!mine?.isTop?.(),
    backend: renderer.backend?.isWebGPUBackend ? 'webgpu' : 'webgl', passes: drawn, postFailed: !!d.failed, msaa: (renderer.samples ?? 0) > 1 && !drawn.includes('taa'),
    shadows: !!renderer.shadowMap?.enabled, gi: !giVolumes ? 'none' : g.off ? 'unsupported' : !g.on ? 'off' : g.grid ? 'drawn' : 'unbaked',
    world: { glow: !!d.glow?.enabled, ao: !!d.ssao?.enabled, ssil: !!d.ssil?.enabled, ssr: !!d.ssr?.enabled, autoExposure: !!d.autoExposure?.enabled, giVolumes } };
}
