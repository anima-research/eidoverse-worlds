// bun test/labs/video-full.lab.ts — every row of test/protocol/video-probe.ts. The gate runs that probe's smoke pass, on Linux
// only (#499); this runs the same file with LAB_FULL=1, so the two can't drift apart: the smoke rows, then F (the publisher
// stops: the screen leaves `playing`, look says offline) and G (it restarts: the screen plays again on its own, up to 90 s).
// Run it by hand when the video path changes (client/lib/realize/videos.js, server/video-sources.ts, deploy/projector/, or
// the mediamtx pin), with mediamtx and ffmpeg on PATH, on any OS:
// BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 bun test/labs/video-full.lab.ts
process.env.LAB_FULL = "1";
await import("../protocol/video-probe.ts");
