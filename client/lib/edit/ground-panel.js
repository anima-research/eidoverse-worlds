import { bus, report, CONFIG } from '../base.js';
import { currentTerrainArgs, terrainEditBase, noteTerrainSent } from '../world.js';
import { defsRegistry } from '../defs.js';
import { send as sendRequest } from './writes.js';
import { flashHint } from '../ui/ui.js';
import { selectRow, btn, btnRow } from './rows.js';
import { paletteDefaults, terrainArgs, grassArgs, groundChoice } from '../../../shared/ground-defs.js';
import { state, onWorldChange } from '../state.js';
import { stateLines } from '../ui/override-status.js';
import { getGrassQuality, getGrassShed, getGrassDensity, getGrassApplied } from '../terrain.js';

const st = { tint: null, shape: null, seed: 7, density: null, grass: false, plant: null, height: null };
let offNow = null, offBudget = null, offSeed = null, seenGrass, want, sending = false, reseed = () => {};
const bagSig = (o) => JSON.stringify(o ?? null, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
const ground = (component, value) => sendRequest(value == null ? { verb: 'delete', args: { id: '@world', component } } : { verb: 'set', args: { id: '@world', component, value } }, { what: component });
const worldGrass = () => { const g = state.st?.grass; return g && !g.clear ? g : null; };

async function syncGrass() {
  if (sending || want === undefined) return;
  if (bagSig(want) === bagSig(worldGrass())) { want = undefined; reseed(true); return; }
  const bag = want;
  sending = true;
  let r = null;
  try { r = await ground('grass', bag); } catch { }
  sending = false;
  if (r?.ok && bagSig(want) !== bagSig(bag)) return syncGrass();
  want = undefined;
  reseed(true);
}

export function paintGround(body) {
  if (body.dataset.init) return;
  body.dataset.init = '1';
  const paint = (reg) => {
    body.innerHTML = '';
    const pal = reg.groundPalette;
    if (!pal?.tints || !pal.shapes || !pal.plantings || !pal.grassHeight || !pal.grassDensity) {
      body.innerHTML = '<div style="color:var(--dim);font-size:11px">this world serves no ground palette (defs/ground/_palette.json)</div>';
      return;
    }
    const def = paletteDefaults(pal);
    if (!pal.tints[st.tint]) st.tint = def.tint;
    if (pal.shapes[st.shape] == null) st.shape = def.shape;
    if (pal.grassHeight[st.height] == null) st.height = def.height;
    if (pal.grassDensity[st.density] == null) st.density = def.density;
    if (!pal.plantings[st.plant]) st.plant = def.plant;

    const fresh = () => terrainArgs(pal, { seed: st.seed, shape: st.shape, tint: st.tint });
    const growTerrain = (patch = {}) => {
      const cur = terrainEditBase();
      ground('terrain', noteTerrainSent(cur ? { ...cur, ...patch } : { ...fresh(), ...patch }));
    };
    const growGrass = (dial = null) => {
      const full = grassArgs(pal, st);
      if (!full) { flashHint('nothing to grow: this ground palette has no plantings'); return; }
      const have = want !== undefined ? want : worldGrass();
      let args = full;
      if (dial && dial !== 'plant' && have) {
        args = { ...have };
        const key = { height: 'height', density: 'density', tint: 'color' }[dial];
        if (key && key in full) args[key] = full[key];
        else if (dial === 'tint' && isBlade()) delete args.color;
        if (bagSig(args) === bagSig(have)) return true;
      }
      st.grass = true;
      want = args; syncGrass();
      return true;
    };
    const isBlade = () => !!pal.plantings[st.plant]?.blade;

    const capWord = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
    body.appendChild(btnRow(...Object.keys(pal.shapes).map((k) =>
      btn(capWord(k), () => { st.shape = k; growTerrain({ amplitude: pal.shapes[k] }); flashHint(`terrain: ${k}`); }))));
    body.appendChild(btnRow(btn('↻ Reshuffle', () => { st.seed = Math.floor(Math.random() * 9999); growTerrain({ seed: st.seed }); })));
    body.appendChild(heightmapRow());

    {
      const lvl = document.createElement('input');
      lvl.type = 'number'; lvl.step = '0.25'; lvl.title = 'Water level (m)';
      lvl.style.cssText = 'width:4.5em;font-size:11px';
      const cur = (state.st?.water ?? currentTerrainArgs()?.water)?.level;
      if (Number.isFinite(cur)) lvl.value = String(cur);
      else fetch(`/heightmap?world=${encodeURIComponent(CONFIG.world)}&format=json`).then((r) => (r.ok ? r.json() : null))
        .then((m) => { if (m && !lvl.value) lvl.value = (m.min + (m.max - m.min) * 0.25).toFixed(1); }).catch(() => {});
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;gap:4px;align-items:center;font-size:11px;color:var(--dim)';
      row.append('💧 Level', lvl, 'm');
      body.appendChild(row);
      body.appendChild(btnRow(
        btn('Fill', () => {
          const level = Number(lvl.value);
          if (!Number.isFinite(level)) { flashHint('set a water level first'); return; }
          ground('water', { ...(state.st?.water ?? {}), level });
          flashHint(`water at ${level} m`);
        }),
        btn('Drain', () => { ground('water', null); flashHint('water drained'); }),
      ));
    }

    const lines = stateLines();
    lines.el.classList.add('ground-now');
    const readNow = () => {
      const g = state.st?.grass;
      let world;
      if (!g || g.clear) world = 'no grass';
      else {
        const named = Object.entries(pal.plantings).find(([, v]) => v?.args?.species && v.args.species === g.species)?.[0];
        world = `${named ?? g.species ?? 'grass'}${named && named !== g.species ? ` (${g.species})` : ''}`
          + `${g.density != null ? ` · density ${g.density}` : ''}${g.height != null ? ` · height ${g.height}` : ''}`;
      }
      let you = null;
      if (g && !g.clear) {
        const cap = getGrassQuality(), shed = getGrassShed(), eff = getGrassDensity();
        const rep = getGrassApplied();   // what the renderer applied, not only the requested factor (G2-028; skypanel's row reads the same)
        if (cap === 'off') you = 'no grass drawn (your grass setting in Video settings is off)';
        // no field yet (the world names grass, the grow hasn't built it): nothing is drawn, so never "drawing ×n"
        else if (eff < 1 && !rep.field) you = `grass density set to ×${+eff.toFixed(2)} (grass isn't built yet)`;
        else if (eff < 1 && rep.status !== 'applied') {
          const ask = `grass density set to ×${+eff.toFixed(2)}`;
          you = rep.status === 'partial' ? `${ask} (applied to some grass patches only)`
            : rep.status === 'unknown' ? `${ask} (actual density unavailable)`
              : `${ask}, but the grass isn't drawing at that density`;
        }
        else if (eff < 1) you = `drawing ×${+eff.toFixed(2)} of it (${shed < 1 ? `auto governor ×${+shed.toFixed(2)}` : ''}${shed < 1 && cap !== 'full' ? ', ' : ''}${cap !== 'full' ? `your grass setting ${cap}` : ''})`;
      }
      lines.set(world, you);
    };
    readNow();
    offNow?.(); offNow = onWorldChange(readNow);
    offBudget?.(); offBudget = bus.on('grass-budget', readNow) ?? null;
    body.appendChild(lines.el);
    const cap = document.createElement('div');
    cap.style.cssText = 'font-size:10px;color:var(--dim);padding:0 2px 2px';
    cap.textContent = 'Below: what 🌱 Grow plants';
    body.appendChild(cap);

    const plant = selectRow('Plant', Object.keys(pal.plantings), st.plant, (v) => {
      st.plant = v;
      syncPlantControls();
      if (st.grass) growGrass('plant');
    });
    body.appendChild(plant.row);

    const h = selectRow('Height', Object.keys(pal.grassHeight), st.height, (v) => {
      st.height = v;
      if (st.grass && isBlade()) growGrass('height');
    });
    body.appendChild(h.row);
    syncPlantControls();

    function syncPlantControls() {
      h.row.style.display = isBlade() ? '' : 'none';
    }
    const seed = (ev) => {
      if (ev?.type === 'reset') want = undefined;
      if (sending || want !== undefined) return;
      const g = worldGrass(), sig = bagSig(g);
      if (sig === seenGrass && ev !== true) return;
      seenGrass = sig;
      const c = g ? groundChoice(pal, null, g) : null;
      st.grass = !!c?.plant;
      if (!c?.plant) return;
      st.plant = plant.select.value = c.plant;
      if (c.height) st.height = h.select.value = c.height;
      if (c.density) st.density = dens.select.value = c.density;
      const col = pal.plantings[c.plant]?.blade ? pal.plantings[c.plant].tint : null;
      const t = col ? Object.keys(pal.tints).find((k) => (pal.tints[k]?.[col] ?? null) === (g.color ?? null)) : null;
      if (col) { st.tint = t ?? null; tint.select.value = t ?? ''; }
      syncPlantControls();
    };

    const dens = selectRow('Grass', Object.keys(pal.grassDensity), st.density, (v) => {
      st.density = v;
      if (st.grass) growGrass('density');
    });
    body.appendChild(dens.row);
    body.appendChild(btnRow(
      btn('🌱 Grow', () => { if (growGrass()) flashHint(`${st.plant} growing`); }),
      btn('Mow', () => { st.grass = false; want = null; syncGrass(); flashHint('field cleared'); }),
    ));

    const tint = selectRow('Tint', Object.keys(pal.tints), st.tint, (v) => {
      st.tint = v;
      growTerrain({ layers: terrainArgs(pal, { tint: v }, terrainEditBase() ?? fresh()).layers });
      if (st.grass) growGrass('tint');
    });
    body.appendChild(tint.row);
    seenGrass = undefined; reseed = seed; seed();
    offSeed?.(); offSeed = onWorldChange(seed);
  };

  function heightmapRow() {
    const wrap = document.createElement('div');
    wrap.style.cssText = 'display:flex;flex-direction:column;gap:3px;padding:2px 0';
    const num = (title) => {
      const i = document.createElement('input');
      i.type = 'number'; i.step = '0.5'; i.title = title;
      i.style.cssText = 'width:4.5em;font-size:11px';
      return i;
    };
    const lo = num('height (m) that black maps to'), hi = num('height (m) that white maps to');
    const range = document.createElement('div');
    range.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;align-items:center;font-size:11px;color:var(--dim)';   // wraps at a phone's width (panels-tour-probe)
    range.append('Black', lo, 'm  White', hi, 'm');
    const fillRange = () => fetch(`/heightmap?world=${encodeURIComponent(CONFIG.world)}&format=json`)
      .then((r) => (r.ok ? r.json() : null))
      .then((m) => { if (m && !lo.value && !hi.value) { lo.value = (+m.min).toFixed(1); hi.value = (+m.max).toFixed(1); } })
      .catch(() => {});
    const file = document.createElement('input');
    file.type = 'file'; file.accept = 'image/png'; file.style.display = 'none';
    file.onchange = async () => {
      const f = file.files?.[0];
      file.value = '';
      if (!f) return;
      flashHint('uploading heightmap…');
      try {
        const q = new URLSearchParams({ as: 'heightmap', name: f.name });
        const r = await fetch(`/upload?${q}`, { method: 'POST', body: f, headers: CONFIG.token ? { authorization: `Bearer ${CONFIG.token}` } : {} });
        if (!r.ok) throw new Error(await r.text());
        const up = await r.json();
        const min = up.meta?.min ?? Number(lo.value), max = up.meta?.max ?? Number(hi.value);
        if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
          flashHint('set the black/white heights first — this image does not say its range');
          return;
        }
        lo.value = (+min).toFixed(1); hi.value = (+max).toFixed(1);
        const cur = terrainEditBase() ?? { seed: st.seed, segments: 200, layers: terrainArgs(pal(), { tint: st.tint }).layers };
        const next = noteTerrainSent({
          ...cur, size: up.meta?.size ?? cur.size ?? 160,
          segments: Math.max(cur.segments ?? 200, Math.min(512, Math.max(up.w, up.h) - 1)),
          heightmap: { grid: up.grid, min, max }, features: [],
        });
        const beside = [...Object.keys(state.st?.terrainFeatures ?? {}).map((k) => `terrain-feature:${k}`), ...Object.keys(state.st?.terrainTiles ?? {}).map((k) => `terrain-tile:${k}`)];
        if (!beside.length) ground('terrain', next);
        else sendRequest({ verb: 'batch', args: { requests: [{ verb: 'set', args: { id: '@world', component: 'terrain', value: next } },
          ...beside.map((component) => ({ verb: 'delete', args: { id: '@world', component } }))] } }, { what: 'terrain' });
        flashHint(`heightmap ${up.w}×${up.h} (${up.bits}-bit): ${(+min).toFixed(1)} to ${(+max).toFixed(1)} m`);
      } catch (e) { report('heightmap import', e); flashHint(`heightmap import failed: ${e.message ?? e}`); }
    };
    wrap.append(btnRow(
      btn('⬇ Export heightmap', () => {
        const a = document.createElement('a');
        a.href = `/heightmap?world=${encodeURIComponent(CONFIG.world)}&res=257`;
        a.download = `${CONFIG.world}-heightmap.png`;
        a.click();
      }),
      btn('⬆ Import heightmap', () => file.click()),
    ), range, file);
    fillRange();
    return wrap;
  }
  const pal = () => lastPal;
  let lastPal = null;
  const fill = () => defsRegistry().then((reg) => { lastPal = reg.groundPalette; paint(reg); }).catch((e) => report('ground palette', e));
  fill();
  bus.on('defs-updated', fill);
}
