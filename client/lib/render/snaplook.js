// snaplook — what an agent's screenshot may ask of the renderer's look (render/net_capture.js setSnapLook): a quality tier
// held for one picture, and a note on how the picture was drawn (shared/snapframe.js snapRenderLine words it).
import { renderer } from '../core.js';
import { settings } from '../settings.js';
import { state } from '../state.js';
import { postDebug } from './post.js';
import { giDebug } from './gi.js';

/** What a quality holds: the look a tier sets that changes live (post effects, anti-aliasing, shadows, GI). The sky, grass and
 *  model detail stay the renderer's, and a setting that needs a reload (MSAA, the lamp count) is never held (settings.hold). */
export const SNAP_LOOK = ['post.enabled', 'post.glow', 'post.ao', 'post.ssil', 'post.autoExposure', 'render.screenSpaceAA', 'render.debanding',
  'shadows.enabled', 'shadows.sunResolution', 'shadows.casters', 'shadows.spotResolution', 'shadows.groundCue', 'gi.quality'];

/** Hold `quality`'s values of SNAP_LOOK over the renderer's own; returns the release. */
export const holdLook = (quality) => settings.hold(Object.fromEntries(SNAP_LOOK.map((id) => [id, settings.onTier(id, quality)])));

/** How this picture was drawn: the tier, the effects drawn, and what the world asks for. */
export function lookInfo(asked) {
  const e = (id) => settings.effective(id), on = !!e('post.enabled'), d = postDebug(), es = state.st?.entities ?? {}, g = giDebug();
  let giVolumes = 0; for (const id in es) if (es[id]?.['gi-volume'] !== undefined) giVolumes++;
  return { quality: asked ?? settings.tier(), own: settings.tier(), asked: !!asked, backend: renderer.backend?.isWebGPUBackend ? 'webgpu' : 'webgl',
    glow: on ? e('post.glow') : 0, ao: on ? e('post.ao') : 0, ssil: on ? e('post.ssil') : 0, autoExposure: on && !!e('post.autoExposure'),
    aa: e('render.screenSpaceAA'), msaa: !!e('render.msaa'), shadows: !!e('shadows.enabled'), gi: g.level === 'off' ? 'off' : `${g.level}${g.grids?.length ? '' : ' (not baked yet)'}`,
    world: { glow: !!d.glow?.enabled, ao: !!d.ssao?.enabled, ssil: !!d.ssil?.enabled, autoExposure: !!d.autoExposure?.enabled, giVolumes } };
}
