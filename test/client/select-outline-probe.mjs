// gate: lane=browser
// select-outline-probe — the selection line in the finished picture (select-outline.js), read back pixel by pixel. On WebGL 2:
// headless Chrome on Linux and macOS takes a WebGPU device away about a second into the page (gpu-noise.ts). Not on Windows, whose
// runner has no WebGL 2 context to force: n/a there. select-outline-test holds which meshes are picked; this holds what is drawn.
//   bun test/client/select-outline-probe.mjs [--shots <dir>]
import { launchBrowser, ownedWorld, checker } from '../harness/probe-harness.mjs';
import { until } from '../gate/wait.ts';
import { lostOptional } from '../harness/gpu-noise.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
const { check, done } = checker();
if (process.platform === 'win32') { console.log(lostOptional('select-outline-probe', 'pixels', 'no WebGL 2 context to force on the Windows runner')); check('n/a on Windows', true); done(''); }
else {
const dir = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
const world = await ownedWorld({ worlds: ['outline'], env: { SKIP_OPT_SWEEP: '1' } });
const { browser, close } = await launchBrowser();
try {
  // A macOS runner sometimes gives a page that draws nothing at all (every picture blank, no error: PR #586, twice). The first two
  // pictures are taken before the outline is loaded into the frame: blank there is the machine, and a fresh page may try again; blank
  // only later is the outline's doing, and stays red.
  let r, ctx, errors;
  for (let attempt = 1; ; attempt++) {
  ctx = await browser.newContext({ viewport: { width: 640, height: 480 } }); errors = []; const pg = await ctx.newPage();
  pg.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); }); pg.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));
  await pg.goto(`${world.origin}/?world=outline&name=eyes&key=${world.key}&lite=0&webgl=1`);
  await until('the page is live', () => pg.evaluate(() => import('/lib/net.js').then((m) => m.net.status === 'live')), { ms: 90000 });
  r = await pg.evaluate(async () => {
    const { THREE, scene, camera, renderer } = await import('/lib/core.js'), { captureFrame } = await import('/lib/render/capture.js');
    const { syncSelectOutline, clearSelectOutline, selectOutlineDebug } = await import('/lib/edit/select-outline.js');
    const Y = 400, things = new Map(), put = (id, w, h, z) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.2), new THREE.MeshBasicMaterial({ color: 0x804020 })); m.position.set(0, Y, z); m.frustumCulled = false; scene.add(m); things.set(id, m); return m; };
    const plate = put('plate', 3, 3, -8), chip = put('chip', 1, 1, -6), wall = put('wall', 9, 9, -4); wall.visible = false;
    const shots = {};
    // one synchronous step per picture: nothing else in the page gets to move the camera or the selection before the readback
    const take = (name, ids) => { camera.position.set(0, Y, 0); camera.rotation.set(0, 0, 0); camera.updateMatrixWorld(true);
      syncSelectOutline(ids, things); captureFrame(); shots[name] = captureFrame(); };
    const plain = (name) => { camera.position.set(0, Y, 0); camera.rotation.set(0, 0, 0); camera.updateMatrixWorld(true); captureFrame(); shots[name] = captureFrame(); };
    plain('bare'); wall.visible = true; plain('bareWall'); wall.visible = false;
    take('none', []); take('chip', ['chip']); const shown = selectOutlineDebug().shown; take('plate', ['plate']); take('both', ['plate', 'chip']);
    wall.visible = true; take('wall', []); take('behind', ['plate']); wall.visible = false;
    scene.overrideMaterial = new THREE.MeshBasicMaterial({ color: 0x888888 }); take('flat', []); take('flatChip', ['chip']); scene.overrideMaterial = null;
    const ratio = renderer.getPixelRatio(), wire = put('wire', 0.006, 3, -8); wire.position.x = 0.0043;   /* half a pixel: in one column, not two */ plate.visible = chip.visible = false; renderer.setPixelRatio(2); take('wireOff', []); take('wire', ['wire']); renderer.setPixelRatio(ratio);
    clearSelectOutline(); for (const m of things.values()) m.removeFromParent();
    const read = async (url) => { const im = new Image(); im.src = url; await im.decode(); const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const g = c.getContext('2d'); g.drawImage(im, 0, 0); return g.getImageData(0, 0, c.width, c.height); };
    // where two pictures differ: how many pixels, and how many of those are inside the middle of the picture (on the chip itself)
    const diff = async (a, b) => { const p = await read(shots[a]), q = await read(shots[b]); let n = 0, mid = 0;
      for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) { const k = (y * p.width + x) * 4;
        if (Math.abs(p.data[k] - q.data[k]) + Math.abs(p.data[k + 1] - q.data[k + 1]) + Math.abs(p.data[k + 2] - q.data[k + 2]) > 40) { n++; if (Math.abs(x - p.width / 2) < 10 && Math.abs(y - p.height / 2) < 10) mid++; } }
      return { n, mid }; };
    // along the picture's middle row, on a sharp screen: how wide the line round an upright wire is, and how many pixels in it were left out
    const across = async (a, b) => { const p = await read(shots[a]), q = await read(shots[b]), hit = []; for (let x = 0; x < p.width; x++) { const k = ((p.height >> 1) * p.width + x) * 4; if (Math.abs(p.data[k + 1] - q.data[k + 1]) > 15) hit.push(x); } const wide = hit.length ? hit.at(-1) - hit[0] + 1 : 0; return { of: p.width, wide, left: wide - hit.length }; };
    return { shots, wire: await across('wireOff', 'wire'), backend: renderer.backend?.isWebGLBackend === true, shown, bare: await diff('bare', 'bareWall'), page: { lost: renderer.getContext?.()?.isContextLost?.() ?? null, gpuLost: !!globalThis.__gpuLost?.fired, size: [renderer.domElement.width, renderer.domElement.height], calls: renderer.info.render.calls }, boxes: await diff('none', 'wall'), chip: await diff('none', 'chip'), front: await diff('plate', 'both'), behind: await diff('wall', 'behind'), flat: await diff('flat', 'flatChip') };
  });
  if (r.bare.n > 10000 || attempt === 3) break;
  const { shots: _, ...why } = r; console.log(`select-outline-probe: page ${attempt} drew nothing before the outline was used, trying a fresh one — ${JSON.stringify({ ...why, errors: errors.slice(0, 5) })}`);
  await ctx.close();
  }
  const { shots, ...px } = r;
  if (dir) { mkdirSync(dir, { recursive: true }); for (const [k, v] of Object.entries(shots)) writeFileSync(`${dir}/${k}.png`, Buffer.from(v.split(',')[1], 'base64')); }
  const say = JSON.stringify({ ...px, errors: errors.slice(0, 5) });
  check('(precondition) the page draws on WebGL 2', px.backend, say);
  check('(precondition) the page draws at all, before the outline is used', px.bare.n > 10000, say);
  check('(precondition) the boxes are in the picture', px.boxes.n > 10000, say);   // a blank page would read as "no line"
  check('a selected thing has a line around it, and nothing drawn over its middle', px.chip.n > 100 && px.chip.mid === 0, say);
  check('a second selected thing in front of the first has its own line, not one shape with it', px.front.n > 100, say);
  check('a selected thing wholly behind a wall draws nothing on the wall', px.behind.n === 0, say);
  check('the line still shows when the view replaces every material (wireframe, flat)', px.flat.n > 100, say);
  check('on a sharp screen (2 pixels to the point) the line round a wire one pixel wide is whole, and as wide as anywhere', px.wire.of === 1280 && px.wire.left === 0 && px.wire.wide >= 11 && px.wire.wide <= 16, say);
  await ctx.close();
} catch (e) { check('probe ran', false, e.stack ?? e.message); }
finally { try { await close(); } catch {} try { await world.close(); } catch {} }
done('');
}
