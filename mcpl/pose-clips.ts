import { CLIP_FILES, CLIP_SLOTS, SEAT_CLIP_FILE } from '../shared/clip-defs.js';
import { parsePoseAnimation, retargetPoseAnimation } from '../client/lib/avatar/pose-clips.js';

export class PoseClips {
  private roster: Promise<Map<string, string>> | null = null;
  private clips = new Map<string, Promise<any>>();
  private retargeted = new WeakMap<object, Map<object, any>>();
  constructor(private base: string) {}
  async load(slot: string) {
    if (slot !== 'sitchair' && !CLIP_SLOTS.includes(slot)) throw new Error(`unsupported posture clip: ${slot}`);
    const file = slot === 'sitchair' ? SEAT_CLIP_FILE : (CLIP_FILES as any)[slot] ?? slot;
    // the world's roster of clip paths: an answer is kept (a 4xx, or JSON that isn't a list: no roster here); a read that threw or met a 408, 429 or 5xx
    // falls back to the default paths for this clip only, and the next clip asks again
    const roster = this.roster ??= fetch(`${this.base}/animations`, { cache: 'no-store', signal: AbortSignal.timeout(10_000) })
      .then(async r => { if (r.status === 408 || r.status === 429 || r.status >= 500) throw new Error(`HTTP ${r.status}`); const j = r.ok ? await r.json() : null; return new Map<string, string>(Array.isArray(j) ? j.map((e: any) => [e?.name, e?.path]) : []); });
    const byName = await roster.catch(() => { if (this.roster === roster) this.roster = null; return new Map<string, string>(); });
    const path = byName.get(file) ?? `eidoverse/assets/animations/${file}.vrma`;
    if (!this.clips.has(path)) {
      const pending = (async () => {
        const r = await fetch(`${this.base}/library/${path}`, { signal: AbortSignal.timeout(10_000) });
        if (!r.ok) throw new Error(`posture clip ${slot}: HTTP ${r.status}`);
        return parsePoseAnimation(await r.arrayBuffer());
      })();
      this.clips.set(path, pending);
      pending.catch(() => { if (this.clips.get(path) === pending) this.clips.delete(path); });
    }
    return this.clips.get(path)!;
  }

  apply(animation: any, body: any, time: number, rigKey: object = body.av.vrm) {
    if (!body?.av?.vrm?.humanoid || !Object.keys(body.av.vrm.humanoid.humanBones ?? {}).length) {
      return { clip: null, duration: 0, time: 0 };
    }
    let bound = this.retargeted.get(rigKey);
    if (!bound) { bound = new Map(); this.retargeted.set(rigKey, bound); }
    if (!bound.has(animation)) {
      const clip = retargetPoseAnimation(animation, body.av.vrm);
      bound.set(animation, { clip, tracks: clip.tracks.map((track: any) => {
        const dot = track.name.lastIndexOf('.');
        return { name: track.name.slice(0, dot), property: track.name.slice(dot + 1), sample: track.createInterpolant() };
      }) });
    }
    const { clip, tracks } = bound.get(animation);
    const t = clip.duration > 0 ? ((time % clip.duration) + clip.duration) % clip.duration : 0;
    for (const { name, property, sample } of tracks) {
      const node = body.av.nodes[name];
      if (!node || !['quaternion', 'position'].includes(property)) continue;
      node[property].fromArray(sample.evaluate(t));
    }
    body.av.root.updateMatrixWorld(true);
    return { clip: animation, duration: clip.duration, time: t };
  }
}
