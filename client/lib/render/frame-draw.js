/** The frame loop's world draw. A session that draws on demand (CONFIG.drawOnDemand, which ?renderer sets) draws only
 *  inside a snapshot, where captureFrame (capture.js) renders the frame it sends, so its frame loop skips the draw;
 *  every other session draws each frame. */
export const frameDraw = (config, draw) => () => { if (!config.drawOnDemand) draw(); };
